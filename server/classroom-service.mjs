import { publishTurn, waitForTurn, readingCadence } from './turn-notify.mjs';
import { balancedRandomGroups } from './groups.mjs';
import { handleRecess, recessTeacherAllowed } from './recess-service.mjs';
import LEGACY_BANK from './question-bank-v0.10.json' with { type: 'json' };
import { abilityFor, abilityFields, recordFirstAnswer, countAbilityUse, blizzardMovement, movementOptions, evidenceFor } from './character-abilities.mjs';
import { PROPERTY_TILES, economyEnabled, economyRules, propertyAt, publicProperties, assetTotals } from './property-economy.mjs';

import { ATTACK_CARD_EDITION, attackRules, newRules, drawEvent, price, quotes, sell, coverToll } from './classroom-cards.mjs';

const DEFAULT_RULES = { reward: 10, snowmobilePrice: 30, jeepPrice: 60 };
const VEHICLES = { scooter: 1, snowmobile: 2, jeep: 3 };
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BOARD_SIZE = 32;
const KNOWLEDGE = Array.from({ length: BOARD_SIZE }, (_, i) => i).filter(i => ![0, 5, 13, 21, 29].includes(i));
const encoder = new TextEncoder();
class ApiError extends Error {
  constructor(status, code, message, details) { super(message); Object.assign(this, { status, code, details }); }
}
const fail = (status, code, message, details) => { throw new ApiError(status, code, message, details); };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
const iso = value => new Date(value).toISOString();
const clone = value => JSON.parse(JSON.stringify(value));
const mod = value => (value % BOARD_SIZE + BOARD_SIZE) % BOARD_SIZE;
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const changes = result => Number(result?.meta?.changes ?? result?.changes ?? 0);
const rows = result => result?.results || [];
const individualAssets = room => room.data.assetMode === 'individual';
const startingAssets = () => ({ vehicle: 'scooter', ownedVehicles: ['scooter'], diceCount: 1, coins: 0, totalEarned: 0, pos: 0 });
const assetHolder = (room, player, group) => individualAssets(room) ? player : group;
const firstLapRequired = room => economyEnabled(room) && (room.data.firstLapRequired === true || room.status === 'lobby');
const firstLapComplete = player => player.firstLapProgress === BOARD_SIZE;
// A turn may contain a confirmed dice leg and a separate card leg. Both run
// in the same revision-checked transaction as the position and landing cost.
function advanceLap(room, player, turn, steps) {
  if (attackRules(room) && steps) {
    // Older preview saves have a capped first lap but still carry their tile.
    // Retain negative distance when backing over start to prevent repeat payouts.
    const carried = player.lapRemainder ?? (player.firstLapProgress < 0 ? player.firstLapProgress : player.pos);
    const distance = carried + steps;
    const laps = Math.max(0, Math.floor(distance / BOARD_SIZE));
    player.lapRemainder = distance - laps * BOARD_SIZE;
    if (laps) {
      const bonus = 20 * laps;
      if (!Number.isSafeInteger(player.coins + bonus) || !Number.isSafeInteger(player.totalEarned + bonus))
        fail(409, 'balance_limit', '遊戲幣數值已達可處理上限。');
      player.coins += bonus;
      player.totalEarned += bonus;
      turn.lapBonus = (turn.lapBonus || 0) + bonus;
    }
  }
  if (!firstLapRequired(room) || firstLapComplete(player)) return;
  player.firstLapProgress = Math.min(BOARD_SIZE, (player.firstLapProgress ?? 0) + steps);
}
// Match the visible route to a Chance destination. A half-board tie goes forward.
function destinationSteps(from, to) {
  const forward = mod(to - from);
  return forward <= BOARD_SIZE / 2 ? forward : forward - BOARD_SIZE;
}
function requireClassroomClient(request, room) {
  const version = request.headers.get('x-na-classroom-version');
  if (individualAssets(room) && version !== '15' && (newRules(room) || !(economyEnabled(room) ? version === '14' : ['13', '14'].includes(version)))) fail(426, 'client_update_required', '課堂介面已更新，請重新整理頁面後繼續；原有進度仍保留。');
}
function classDetails(classId) {
  const grade = Math.floor(classId / 100), number = classId % 100;
  if (!integer(classId, 101, 910) || !integer(grade, 1, 9) || !integer(number, 1, grade <= 6 ? 3 : 10)) fail(400, 'invalid_class', '班級編號不在學校班級範圍內。');
  return { grade, seatMax: grade < 6 ? 30 : grade === 6 ? 33 : 40, capacityMax: 40, level: grade <= 2 ? 'L' : grade <= 6 ? 'M' : 'H' };
}
function validateRules(value = DEFAULT_RULES) {
  if (!record(value) || !integer(value.reward, 1, 1000) || !integer(value.snowmobilePrice, value.reward, 100000) || !integer(value.jeepPrice, value.snowmobilePrice, 100000)) fail(400, 'invalid_rules', '獎金與價格需為有效整數，且車價須符合升級順序。');
  return { reward: value.reward, snowmobilePrice: value.snowmobilePrice, jeepPrice: value.jeepPrice };
}
function context(options) {
  return {
    now() { const value = typeof options.now === 'function' ? options.now() : Date.now(); const ms = typeof value === 'number' ? value : Date.parse(value); if (!Number.isFinite(ms)) throw Error('Invalid server clock'); return ms; },
    uuid() { return options.uuid ? options.uuid() : crypto.randomUUID(); },
    random() { const value = options.random ? options.random() : crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296; if (!Number.isFinite(value) || value < 0 || value >= 1) throw Error('Invalid server random'); return value; }
  };
}
async function digest(value) { return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))), b => b.toString(16).padStart(2, '0')).join(''); }
async function mac(env, value) {
  if (typeof env.CLASSROOM_SECRET !== 'string' || env.CLASSROOM_SECRET.length < 32) fail(503, 'server_configuration', '課堂憑證服務尚未完成設定。');
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.CLASSROOM_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(value)));
}
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
async function studentToken(env, roomId, playerId, requestId) { return `na1.${roomId}.${playerId}.${hex(await mac(env, `student:${roomId}:${playerId}:${requestId}`))}`; }
async function recoveryCode(env, roomId, playerId, requestId) { const bytes = await mac(env, `recovery:${roomId}:${playerId}:${requestId}`); return Array.from(bytes.slice(0, 8), b => ALPHABET[b % ALPHABET.length]).join(''); }
function roomCode() { const out = []; while (out.length < 6) for (const b of crypto.getRandomValues(new Uint8Array(16))) { if (b < Math.floor(256 / ALPHABET.length) * ALPHABET.length) out.push(ALPHABET[b % ALPHABET.length]); if (out.length === 6) break; } return out.join(''); }
function teacherId(request) { const id = request.headers.get('oai-authenticated-user-id')?.trim(); if (!id || id.length > 256) fail(401, 'teacher_auth_required', '請先使用教師帳號登入。'); return id; }
function bearer(request) { const value = request.headers.get('authorization'); return value?.startsWith('Bearer ') ? value.slice(7).trim() : null; }
function tokenParts(token) { const parts = token?.split('.'); if (!parts || parts.length !== 4 || parts[0] !== 'na1' || !UUID.test(parts[1]) || !UUID.test(parts[2]) || !/^[a-f0-9]{64}$/.test(parts[3])) fail(401, 'invalid_student_token', '學生憑證無效，請重新加入或請教師提供換機碼。'); return { roomId: parts[1], playerId: parts[2] }; }
async function readBody(request) {
  if (!/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) fail(415, 'json_required', '請以 JSON 傳送資料。');
  const length = Number(request.headers.get('content-length') || 0); if (length > 16384) fail(413, 'body_too_large', '請求資料超過大小限制。');
  const reader = request.body?.getReader(); let size = 0, chunks = [];
  if (reader) { while (true) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength; if (size > 16384) { await reader.cancel(); fail(413, 'body_too_large', '請求資料超過大小限制。'); } chunks.push(next.value); } }
  const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  let body; try { body = JSON.parse(new TextDecoder().decode(bytes)); } catch { fail(400, 'invalid_json', 'JSON 格式不正確。'); }
  if (!record(body)) fail(400, 'invalid_json', '請求必須為 JSON 物件。');
  if (!UUID.test(body.requestId || '')) fail(400, 'invalid_request_id', '每次操作需要有效的 requestId。');
  return body;
}
// Older deployments constrain the physical capacity column to 31. The
// per-room limit in state works on that schema without rebuilding a live table.
function unpack(row) { if (!row) fail(404, 'room_not_found', '找不到這個課堂場次。'); try { row.data = JSON.parse(row.state_json); row.rules = JSON.parse(row.rules_json); } catch { fail(500, 'stored_data_invalid', '場次資料暫時無法讀取。'); } if (!Array.isArray(row.data.players) || !Array.isArray(row.data.groups)) fail(500, 'stored_data_invalid', '場次資料暫時無法讀取。'); if (integer(row.data.seatLimit, 1, 40)) row.capacity = row.data.seatLimit; return row; }
async function byId(db, id) { return unpack(await db.prepare('SELECT * FROM classroom_rooms WHERE id = ?').bind(id).first()); }
// Never pass a projected room to the full-document CAS. The view contains
// current questions and public game fields, not the entire classroom archive.
// Answer requests also keep the acting player's complete record for replay.
const projection = Symbol('student projection');
// The classroom capacity is bounded at 40. Use fixed JSON paths rather than
// json_each: scanning virtual tables would bill D1 for each seat and group.
const seatPaths = Array.from({length:40}, (_, i) => '$.players[' + i + ']');
const seatPathSQL = 'CASE ' + seatPaths.map(path =>
  `WHEN json_extract(state_json, '${path}.id') = ?1 THEN '${path}'`).join(' ') + ' END';
const pruneSQL = ['history', 'mutations'].reduce((sql, field) =>
  `json_remove(${sql}, ${seatPaths.map(path => "'"+path+'.'+field+"'").join(', ')})`,
  "json_remove(state_json, '$.questionSnapshots')");
const studentSQL = `SELECT id, code, title, class_id, capacity, status, stage, group_count,
    rules_json, revision, created_at, updated_at, ${pruneSQL} AS state_json,
    CASE WHEN ?3 THEN json_extract(state_json, seat_path) END AS actor,
    json_extract(state_json, '$.questionSnapshots.' || json_extract(state_json, team_path || '.pending.questionRevision')) AS current_q,
    json_extract(state_json, '$.questionSnapshots.' || json_extract(state_json, team_path || '.lastAnswer.questionRevision')) AS last_q
  FROM (SELECT *, '$.groups[' || max(0, CAST(substr(json_extract(state_json, seat_path || '.groupId'), 2) AS INTEGER) - 1) || ']' AS team_path
    FROM (SELECT *, ${seatPathSQL} AS seat_path FROM classroom_rooms WHERE id = ?2))`;
async function studentRoom(db, id, seatId, answering = false) {
  const row = await db.prepare(studentSQL).bind(seatId, id, Number(answering)).first();
  const room = unpack(row);
  const index = room.data.players.findIndex(p => p.id === seatId);
  if (index >= 0) {
    if (answering) {
      if (!row.actor) return byId(db, id);
      const actor = JSON.parse(row.actor);
      if (actor.id !== seatId) throw Error('Inconsistent seat');
      room.data.players[index] = actor;
    }
    const groupId = room.data.players[index].groupId;
    const group = room.data.groups.find(g => g.id === groupId);
    if (group && group.id !== 'g' + (room.data.groups.indexOf(group) + 1)) return byId(db, id);
    room.data.questionSnapshots = {};
    for (const [turn, snapshot] of [[group?.pending, row.current_q], [group?.lastAnswer, row.last_q]]) {
      if (turn?.questionRevision && snapshot) room.data.questionSnapshots[turn.questionRevision] = JSON.parse(snapshot);
    }
  }
  room[projection] = { peers: answering ? room.data.players.map((p,i) => i === index ? null : clone(p)) : null,
    pendingId: room.data.groups.find(g => g.id === room.data.players[index]?.groupId)?.pending?.id,
    questions: Object.keys(room.data.questionSnapshots || {}), groupRevision: room.data.groups.find(g => g.id === room.data.players[index]?.groupId)?.revision };
  return room;
}
// This is a single conditional write, never a read followed by a race.
// The option is private until the main answer. A pick does not advance the
// group revision, invalidate the main ticket or disclose correctness.
async function sideAnswer(db, parts, hash, body, now) {
  const {index, groupIndex, turnId, optionIndex, questionRevision:rev} = body;
  if (!integer(index,0,39) || !integer(groupIndex,0,39) || !UUID.test(turnId) ||
      !integer(optionIndex,0,99) || typeof rev !== 'string' || !/^[a-f0-9]{64}$/.test(rev))
    fail(400,'invalid_side','旁答資料不完整。');
  const saved = await db.prepare(`UPDATE classroom_rooms SET
    state_json=json_set(state_json,?1||'.sidePick',json(?2),?1||'.lastSeen',max(?3,json_extract(state_json,?1||'.lastSeen'))),
    revision=revision+1,updated_at=max(updated_at,?3)
    WHERE id=?4 AND status='active' AND json_extract(state_json,'$.sidePlay')=1
      AND json_extract(state_json,?1||'.id')=?5 AND json_extract(state_json,?1||'.tokenHash')=?6
      AND json_extract(state_json,?1||'.groupId')=json_extract(state_json,?7||'.id')
      AND json_extract(state_json,?7||'.pending.playerId')!=?5
      AND json_extract(state_json,?7||'.pending.id')=?8
      AND json_extract(state_json,?7||'.pending.stage')=stage
      AND json_extract(state_json,?7||'.pending.status')='question'
      AND (json_extract(state_json,'$.readingSeconds') IS NULL OR json_extract(state_json,?7||'.pending.opensAt')<=?3)
      AND json_extract(state_json,?7||'.pending.sideUntil')>?3
      AND json_extract(state_json,?7||'.pending.questionRevision')=?9
      AND json_array_length(state_json,'$.questionSnapshots.'||?9||'.options')>?10
      AND json_extract(state_json,?1||'.sidePick.turnId') IS NOT ?8
    RETURNING revision`).bind(seatPaths[index],JSON.stringify({turnId,option:optionIndex}),now,
      parts.roomId,parts.playerId,hash,'$.groups['+groupIndex+']',turnId,rev,optionIndex).first();
  if (!saved) fail(409,'side_closed','旁答已截止或已送出，請等待本題結果。');
  return json({ok:true,accepted:true});
}

function peerIndices(room,group,actor) {
  return room.data.sidePlay ? room.data.players.flatMap((p,i) =>
    p.id !== actor && group.memberIds.includes(p.id) ? [i] : []) : [];
}

// Read picks from the row being updated, including any committed after the
// actor's SELECT. Split large groups to bound SQL function argument counts.
function creditSQL(source, indices, groupPath, correct) {
  if (!indices?.length) return source;
  if (!integer(correct,0,99)) throw Error('Missing scoring key');
  const fields = [];
  for (const i of indices) {
    if (!integer(i,0,39)) throw Error('Invalid group member');
    const path = seatPaths[i];
    const amount = `CASE WHEN json_extract(state_json,'${path}.sidePick.turnId')=json_extract(state_json,${groupPath}||'.pending.id')
      AND json_extract(state_json,'${path}.sidePick.option')=${correct} THEN 2 ELSE 0 END`;
    for (const key of ['coins','totalEarned']) fields.push(`'${path}.${key}',json_extract(state_json,'${path}.${key}')+${amount}`);
  }
  while (fields.length) source = `json_set(${source},${fields.splice(0,32).join(',')})`;
  return source;
}

async function commitStudent(db, room, player, now, answer) {
  const index = room.data.players.indexOf(player);
  const groupIndex = room.data.groups.findIndex(group => group.id === player.groupId);
  if (index < 0 || (answer && (groupIndex < 0 || !Array.isArray(player.history)))) throw Error('Invalid student patch');
  // Student actions only touch the actor and this group. Another seat updating
  // lastSeen (or another group playing) must not force a new read + write.
  // Keep the original actor JSON from the SELECT, including recovery state.
  // Every change to an active group's board advances its group revision.
  // A changed actor, paused/ended room, new stage or competing answer fails
  // the condition and goes through the normal re-read and authorization.
  if (answer && room[projection] && room.actor) {
    const group = room.data.groups[groupIndex];
    const seatPath = '$.players[' + index + ']';
    const groupPath = '$.groups[' + groupIndex + ']';
    // Preserve peer histories, device credentials and heartbeats. Only
    // explicitly changed game fields (e.g. tolls or card targets) are patched.
    const extra = [];
    let paths = '';
    function setField(path, value) {
      const n = 11 + extra.length;
      paths += ', ?' + n + ', json(?' + (n+1) + ')';
      extra.push(path, JSON.stringify(value));
    }
    for (const [i, before] of room[projection].peers.entries()) {
      if (!before) continue;
      const current = room.data.players[i];
      for (const key of Object.keys(current)) {
        if (JSON.stringify(current[key]) === JSON.stringify(before[key])) continue;
        if (!group.memberIds.includes(current.id) || !/^[a-zA-Z]+$/.test(key) ||
            ['id','groupId','recovery','tokenHash','lastSeen','mutations','history'].includes(key)) throw Error('Invalid peer patch');
        setField(seatPaths[i]+'.'+key,current[key]);
      }
    }
    for (const [rev, question] of Object.entries(room.data.questionSnapshots || {})) {
      if (!room[projection].questions.includes(rev)) setField('$.questionSnapshots.' + rev, question);
    }
    const settling = room.data.sidePlay && group.lastAnswer && group.lastAnswer.turnId === room[projection].pendingId;
    const credited = settling ? creditSQL('state_json',peerIndices(room,group,player.id),'?3',group.lastAnswer.correctIndex) : 'state_json';
    const saved = await db.prepare(`UPDATE classroom_rooms
        SET state_json = json_set(${credited}, ?1, json(?2), ?3, json(?4)${paths}),
            revision = revision + 1, updated_at = max(updated_at, ?5)
        WHERE id = ?6 AND status = 'active' AND stage = ?7
          AND json_extract(state_json, ?1) = ?8
          AND json_extract(state_json, ?3 || '.id') = ?9
          AND json_extract(state_json, ?3 || '.revision') = ?10
        RETURNING revision, updated_at${settling ? ', ' + pruneSQL + ' AS settled' : ''}`)
      .bind(seatPath, JSON.stringify(player), groupPath, JSON.stringify(group),
        now, room.id, room.stage, room.actor, group.id, room[projection].groupRevision, ...extra).first();
    if (!saved) return false;
    if (saved.settled) {
      const committed = JSON.parse(saved.settled);
      for (const [i,p] of room.data.players.entries()) {
        if (committed.players[i].sidePick) p.sidePick = committed.players[i].sidePick;
        p.coins = committed.players[i].coins;
        p.totalEarned = committed.players[i].totalEarned;
      }
    }
    room.revision = saved.revision; room.updated_at = saved.updated_at; return true;
  }
  // A burst of reconnects must not cause one failed room-wide CAS and
  // another SELECT per seat. Patch only this authenticated seat's presence.
  // Keep the original snapshot revision: an unrelated write may have won.
  if (!answer && room[projection] && room.status === 'active' && room.data.sidePlay && groupIndex >= 0) {
    const group = room.data.groups[groupIndex];
    const saved = await db.prepare(`UPDATE classroom_rooms
      SET state_json=json_set(state_json,?1||'.lastSeen',max(?2,json_extract(state_json,?1||'.lastSeen'))),
          updated_at=max(updated_at,?2),revision=revision+1
      WHERE id=?3 AND status='active' AND stage=?4
        AND json_extract(state_json,?1||'.id')=?5
        AND json_extract(state_json,?1||'.tokenHash')=?6
        AND json_extract(state_json,?1||'.groupId')=?7
        AND json_extract(state_json,?8||'.id')=?7
        AND json_extract(state_json,?8||'.revision')=?9`)
      .bind(seatPaths[index],now,room.id,room.stage,player.id,player.tokenHash,group.id,
        '$.groups['+groupIndex+']',group.revision).run();
    return changes(saved) === 1;
  }
  // Older rooms and unprojected rows keep the full revision guard.
  const playerPath = '$.players[' + index + ']';
  const fields = answer ? '?, json(?), ?, json(?)' : '?, ?';
  const values = answer
    ? [playerPath, JSON.stringify(player), '$.groups[' + groupIndex + ']', JSON.stringify(room.data.groups[groupIndex])]
    : [playerPath + '.lastSeen', player.lastSeen];
  const result = await db.prepare(`UPDATE classroom_rooms SET state_json = json_set(state_json, ${fields}),
      revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ? AND json_extract(state_json, ?) = ?`)
    .bind(...values, now, room.id, room.revision, playerPath + '.id', player.id).run();
  if (changes(result) !== 1) return false;
  room.revision++; room.updated_at = now; return true;
}
async function byCode(db, code) { return unpack(await db.prepare('SELECT * FROM classroom_rooms WHERE code = ?').bind(String(code).toUpperCase()).first()); }
function ownedRoom(room, id) { if (room.teacher_id !== id) fail(403, 'room_forbidden', '你無權管理這個場次。'); }
function publicRoom(room) { return { id: room.id, code: room.code, title: room.title, classId: room.class_id, capacity: room.capacity, status: room.status, stage: room.stage, revision: room.revision, ...(room.data.readingSeconds === 15 ? {readingSeconds:15} : {}), ...(room.data.sidePlay ? {sidePlay:true} : {}), assetMode: individualAssets(room) ? 'individual' : 'shared', turnPolicy: individualAssets(room) ? 'cyclic-one' : 'two-rounds', abilitiesEnabled: individualAssets(room), economyEnabled: economyEnabled(room), ...(economyEnabled(room) ? { economyRules: economyRules(room) } : {}), ...(firstLapRequired(room) ? { firstLapRequired: true } : {}), ...(newRules(room) ? { cardEdition: room.data.cardEdition } : {}), clientVersion: newRules(room) ? 15 : individualAssets(room) ? economyEnabled(room) ? 14 : 13 : null, turnsPerRound: 1, turnsPerStage: individualAssets(room) ? null : 2, groupCount: room.group_count, requestedGroupCount: room.group_count, actualGroupCount: room.actual_groups ?? room.data.groups.length, rules: clone(room.rules), createdAt: iso(room.created_at), updatedAt: iso(room.updated_at) }; }
function activePlayerId(group) {
  if (!group.memberIds.length) return null;
  return group.turnPolicy === 'cyclic-one' || group.turnIndex < group.memberIds.length * 2 ? group.memberIds[group.turnIndex % group.memberIds.length] : null;
}
function publicAssets(owner) { return { vehicle: owner.vehicle, ownedVehicles: owner.ownedVehicles.slice(), diceCount: owner.diceCount, coins: owner.coins, totalEarned: owner.totalEarned, pos: owner.pos }; }
function publicPlayer(room, player, now) {
  const group = room.data.groups.find(g => g.id === player.groupId);
  const pending = group?.pending;
  const personal = individualAssets(room);
  const status = !personal && player.answeredThisStage >= 2 ? 'complete' : pending?.playerId === player.id ? (['ability', 'choice', 'property'].includes(pending.status) ? 'choosing' : pending.status === 'revision' ? 'revising' : 'reading') : room.status !== 'active' || !group || activePlayerId(group) !== player.id ? 'waiting' : personal ? 'ready' : player.turnsUsed ? 'waiting' : 'not_started';
  return { id: player.id, studentId: String(room.class_id) + String(player.seat).padStart(2, '0'), seat: player.seat, character: player.character, groupId: player.groupId || null, groupNumber: group ? room.data.groups.indexOf(group) + 1 : null, ...(personal ? { ...publicAssets(player), ...assetTotals(room, player, group),
    ...(newRules(room) ? { perks:clone(player.perks || {}), vehiclePrices:{
      snowmobile:price(player,'vehicle',room.rules.snowmobilePrice), jeep:price(player,'vehicle',room.rules.jeepPrice)
    } } : {}), ...(firstLapRequired(room) ? { firstLapComplete: firstLapComplete(player) } : {}), ...abilityFields(player), abilityActive: Boolean(pending?.playerId === player.id && pending.ability && !['declined', 'unavailable'].includes(pending.ability.phase)) } : {}), turnsUsed: player.turnsUsed, answeredThisStage: player.answeredThisStage, correctThisStage: player.correctThisStage, totalAnswered: player.totalAnswered, correctTotal: player.correctTotal, stage: room.stage, revision: room.revision, status, lastSeen: iso(player.lastSeen), online: now - player.lastSeen < 90000 };
}
function publicGroup(room, group, now) {
  const members = group.memberIds.map(id => publicPlayer(room, room.data.players.find(p => p.id === id), now));
  const personal = individualAssets(room), round = Math.floor(group.turnIndex / group.memberIds.length) + 1;
  return { id: group.id, name: group.name, memberIds: group.memberIds.slice(), members, activePlayerId: activePlayerId(group), ...(personal ? {} : { character: group.character, ...publicAssets(group) }), ...(economyEnabled(room) ? { properties: publicProperties(room, group) } : {}), turnPolicy: personal ? 'cyclic-one' : 'two-rounds', turnIndex: group.turnIndex, round: personal ? round : Math.min(2, round), ...(attackRules(room) ? { sceneRound: round } : {}), turnsUsed: group.turnsUsed, totalTurns: personal ? null : group.memberIds.length * 2, answeredThisStage: members.reduce((n, p) => n + p.answeredThisStage, 0), correctThisStage: members.reduce((n, p) => n + p.correctThisStage, 0), stage: room.stage, revision: group.revision, status: !activePlayerId(group) ? 'complete' : ['ability', 'choice', 'property'].includes(group.pending?.status) ? 'choosing' : group.pending?.status === 'revision' ? 'revising' : group.pending ? 'reading' : personal ? 'ready' : 'waiting' };
}
function safeQuestion(question) {
  const result = {}; for (const key of ['id', 'tile_id', 'tile_name', 'passage', 'question', 'options', 'image_assets', 'source']) if (question[key] !== undefined) result[key] = clone(question[key]);
  if (question.zhuyin) { result.zhuyin = {}; for (const key of ['tile_name', 'passage', 'question', 'options']) if (question.zhuyin[key] !== undefined) result.zhuyin[key] = clone(question.zhuyin[key]); }
  return result;
}
function questionRevision(turn) { return turn.questionRevision || (turn.questionId ? `legacy-v0.10:${turn.questionId}` : null); }
function storedQuestion(room, turn) {
  const revision = questionRevision(turn);
  const question = revision?.startsWith('legacy-v0.10:')
    ? LEGACY_BANK.find(q => q.id === turn.questionId)
    : room.data.questionSnapshots?.[revision];
  if (!question || question.id !== turn.questionId) fail(503, 'question_snapshot_unavailable', '這一回合的題目暫時無法讀取，請稍後重新連線。');
  return question;
}
async function assignTurnQuestion(room, turn, question) {
  if (!question) fail(503, 'question_bank_unavailable', '題目暫時無法讀取。');
  const revision = await digest(JSON.stringify(question));
  room.data.questionSnapshots ||= {};
  // Repeated questions share one immutable snapshot inside this room.
  room.data.questionSnapshots[revision] ||= clone(question);
  turn.questionId = question.id; turn.questionRevision = revision;
  if (turn.ability?.id === 'anne') {
    const evidence = evidenceFor(question);
    turn.ability.phase = evidence.length ? 'applied' : 'unavailable';
    turn.ability.evidence = evidence;
    if (evidence.length) countAbilityUse(room.data.players.find(player => player.id === turn.playerId), turn);
  }
}
function publicPending(room, pending, bank) {
  if (!pending) return null;
  // Never spread a private pending turn. Revision state must not expose the
  // stored answer, question solution or the next unrevealed event.
  const result = {};
  for (const key of ['id', 'playerId', 'seat', 'stage', 'sequence', 'status', 'faces', 'total', 'fromPos', 'rolledPos', 'finalPos', 'movementSteps', 'blizzard', 'event', 'choiceTargets', 'ability', 'abilityUsed', 'property', 'tollReceipt', 'propertyReceipt', 'landLocked', 'lapBonus']) if (pending[key] !== undefined) result[key] = clone(pending[key]);
  if (pending.status === 'revision' && pending.firstAttempt) result.revision = { firstSelectedIndex: pending.firstAttempt.selectedIndex, firstSelectedAnswer: pending.firstAttempt.selectedAnswer, attempt: 2 };
  return { ...result, questionRevision: questionRevision(pending), question: pending.questionId ? safeQuestion(storedQuestion(room, pending)) : null };
}
function publicAnswer(room, answer) {
  if (!answer || answer.finalized === false) return null;
  return { ...clone(answer), questionRevision: questionRevision(answer), question: safeQuestion(storedQuestion(room, answer)) };
}
function stateFor(room, player, bank, now) {
  const group = room.data.groups.find(g => g.id === player.groupId);
  const recentTolls = attackRules(room) ? (group?.recentTolls || []).filter(receipt => receipt.payeeId === player.id) : [];
  const pending = group?.pending;
  const reading = room.data.readingSeconds === 15 && pending?.status === 'question'
    ? { remainingMs: pending.opensAt == null ? null : Math.max(0, pending.opensAt - (room.data.readPausedAt ?? now)),
        ...(pending.playerId === player.id && pending.opensAt == null ? {
          index: room.data.players.indexOf(player), groupIndex: room.data.groups.indexOf(group)
        } : {}) } : null;
  const side = room.data.sidePlay && pending?.status === 'question' && pending.playerId !== player.id && pending.sideUntil
    ? { remainingMs: Math.max(0,pending.sideUntil-(room.data.readPausedAt ?? now)), index: room.data.players.indexOf(player),
        groupIndex: room.data.groups.indexOf(group), picked: player.sidePick?.turnId === pending.id ? player.sidePick.option : null }
    : null;
  const sideResult = room.data.sidePlay && player.sidePick && group?.lastAnswer?.turnId === player.sidePick.turnId
    ? { turnId:player.sidePick.turnId, option:player.sidePick.option, reward:player.sidePick.option === group.lastAnswer.correctIndex ? 2 : 0 } : null;
  return { ...(reading ? {reading} : {}), ...(side ? {side} : {}), ...(sideResult ? {sideResult} : {}), room: publicRoom(room), player: { ...publicPlayer(room, player, now), ...(newRules(room) ? { saleItems:quotes(room,player,group) } : {}) }, group: group ? publicGroup(room, group, now) : null, pending: publicPending(room, group?.pending, bank), lastAnswer: publicAnswer(room, group?.lastAnswer), ...(attackRules(room) && player.lastCardHit ? { lastCardHit: clone(player.lastCardHit) } : {}), ...(recentTolls.length ? { recentTolls: clone(recentTolls) } : {}) };
}
function snapshot(room, now) { const players = room.data.players.map(p => publicPlayer(room, p, now)); return { ok: true, room: publicRoom(room), players, groups: room.data.groups.map(g => publicGroup(room, g, now)), summary: { joined: players.length, capacity: room.capacity, completed: individualAssets(room) ? null : players.filter(p => p.answeredThisStage >= 2).length, participated: players.filter(p => p.answeredThisStage > 0).length, answered: players.reduce((n, p) => n + p.answeredThisStage, 0), correct: players.reduce((n, p) => n + p.correctThisStage, 0), online: players.filter(p => p.online).length } }; }
function groupingSignature(room) { return `${room.group_count}:` + room.data.players.map(p => p.id).sort().join(','); }
function regroup(room, ctx) {
  const result = balancedRandomGroups(room.data.players.map(p => p.id), room.group_count, () => ctx.random());
  room.data.groups = result.groups.map(g => ({ ...g, memberIds: g.playerIds.slice(), ...(individualAssets(room) ? { turnPolicy: 'cyclic-one' } : { character: room.data.players.find(p => p.id === g.playerIds[0]).character, ...startingAssets() }), ...(economyEnabled(room) ? { properties: {} } : {}), turnIndex: 0, turnsUsed: 0, stage: room.stage, revision: 0, pending: null, lastAnswer: null, seen: [] }));
  for (const player of room.data.players) player.groupId = room.data.groups.find(g => g.memberIds.includes(player.id))?.id || null;
  room.data.groupingSignature = groupingSignature(room);
}
// Keep the same active seat and scene round. A new seat goes last this
// round. The offset keeps the historical answer sequence consecutive.
function admitLatePlayer(room, player) {
  const groups = room.data.groups;
  if (groups.length < room.group_count) {
    const n = groups.length + 1;
    groups.push({ id: 'g' + n, name: '第' + n + '組', playerIds: [], memberIds: [],
      turnPolicy: 'cyclic-one', ...(economyEnabled(room) ? {properties:{}} : {}),
      turnIndex: 0, turnsUsed: 0, stage: room.stage, revision: 0, pending: null, lastAnswer: null, seen: [] });
  }
  const group = groups.reduce((best, g) => g.memberIds.length < best.memberIds.length ? g : best);
  const completed = group.memberIds.length ? Math.floor(group.turnIndex / group.memberIds.length) : 0;
  group.turnIndex += completed;
  group.joinOffset = (group.joinOffset || 0) + completed;
  group.memberIds.push(player.id);
  if (group.playerIds) group.playerIds.push(player.id);
  player.groupId = group.id;
  group.revision++;
  room.data.groupingSignature = groupingSignature(room);
}
function replay(entries, body, kind, signature) { const found = entries.find(entry => entry.id === body.requestId); if (!found) return false; if (found.kind !== kind || found.signature !== signature) fail(409, 'idempotency_conflict', '同一操作編號不能用於不同內容。'); return true; }
function remember(entries, body, kind, signature, now, transaction = null) { entries.push({ id: body.requestId, kind, signature, at: now, ...(transaction ? { transaction: clone(transaction) } : {}) }); if (entries.length > 64) entries.splice(0, entries.length - 64); }
async function signature(kind, body) { const copy = { ...body }; delete copy.requestId; return digest(kind + ':' + JSON.stringify(copy)); }
async function cas(db, room, now) {
  if (room[projection]) throw Error('Cannot replace a room from a partial view');
  const result = await db.prepare('UPDATE classroom_rooms SET status = ?, stage = ?, group_count = ?, state_json = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?').bind(room.status, room.stage, room.group_count, JSON.stringify(room.data), now, room.id, room.revision).run();
  if (changes(result) !== 1) return false; room.revision++; room.updated_at = now; return true;
}
async function transact(db, id, ctx, operation, answerActor = null) {
  for (let attempt = 0; attempt < 64; attempt++) {
    const room = answerActor ? await studentRoom(db, id, answerActor, true) : await byId(db, id);
    const result = await operation(room);
    if (result.readonly) return { room, result };
    const committed = answerActor && room[projection]
      ? await commitStudent(db, room, room.data.players.find(p => p.id === answerActor), ctx.now(), true)
      : await cas(db, room, ctx.now());
    if (committed) return { room, result };
    if (attempt > 2) await new Promise(resolve => setTimeout(resolve, Math.min(attempt, 8)));
  }
  fail(409, 'revision_conflict', '場次剛有其他更新，請重試同一次操作。');
}
function authenticatePlayer(room, parts, tokenHash) { const player = room.data.players.find(p => p.id === parts.playerId); if (!player || player.tokenHash !== tokenHash) fail(401, 'invalid_student_token', '學生憑證已失效，請重新加入或使用換機碼。'); return player; }
function canAct(room, player) {
  if (room.status !== 'active') fail(409, 'room_not_active', room.status === 'paused' ? '教師已暫停場次。' : room.status === 'ended' ? '場次已結束。' : '請等待教師開始。');
  const group = room.data.groups.find(g => g.id === player.groupId);
  if (!group) fail(409, 'group_not_assigned', '尚未完成分組。');
  if (activePlayerId(group) !== player.id) fail(403, 'not_your_turn', '目前輪到其他組員操作，請一起閱讀並等待輪序。');
  return group;
}
const pick = (items, ctx) => items[Math.floor(ctx.random() * items.length)];
function shuffled(items, ctx) { const out = items.slice(); for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(ctx.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; } return out; }
function chooseQuestion(room, group, bank, ctx, tile = null, kind = null) {
  const level = classDetails(room.class_id).level, all = bank.filter(q => q.level === level);
  if (!all.length) fail(503, 'question_bank_unavailable', '此學段題庫尚未可用。');
  let pool = tile === null ? all : all.filter(q => Number(q.tile_id) === tile);
  if (kind) pool = all.filter(q => {
    const t = Number(q.tile_id), words = q.passage + ' ' + q.question;
    if (kind === 'truth') return q.options.length === 2;
    if (kind === 'image') return q.image_assets?.length;
    if (kind === 'compare') return [1, 8, 16, 24, 25, 26, 28, 30].includes(t) && /比較|不同|相同|哪一|哪項|何者|哪個/.test(q.question);
    if (kind === 'taiwan') return /臺灣|台灣|李安|蕭青陽/.test(words);
    if (kind === 'history') return [2, 9, 10, 11, 12, 14, 15, 22, 23, 25, 27, 30].includes(t);
    return true;
  });
  const fresh = pool.filter(q => !group.seen.includes(q.id)), anyFresh = all.filter(q => !group.seen.includes(q.id));
  const chosen = pick(fresh.length ? fresh : newRules(room) && [8,16,24].includes(tile) && pool.length ? pool : anyFresh.length ? anyFresh : pool.length ? pool : all, ctx);
  if (!group.seen.includes(chosen.id)) group.seen.push(chosen.id);
  return chosen.id;
}
async function makeTurn(room, player, group, count, bank, ctx) {
  const assets = assetHolder(room, player, group);
  const faces = Array.from({ length: count }, () => 1 + Math.floor(ctx.random() * 6)), total = faces.reduce((sum, n) => sum + n, 0);
  // Only an already queued penalty from an older preview can reach this path.
  const blizzard = attackRules(room) && player.blizzardPending === true;
  const steps = blizzard ? blizzardMovement(total) : total;
  const rolledPos = mod(assets.pos + steps);
  const turn = { id: ctx.uuid(), playerId: player.id, seat: player.seat, stage: room.stage, sequence: group.turnIndex - (group.joinOffset || 0) + 1, status: 'question', faces, total, fromPos: assets.pos, rolledPos, finalPos: rolledPos, event: null, choiceTargets: [], questionId: null, ...(blizzard ? { blizzard: true } : {}) };
  if (individualAssets(room) && player.abilityReady === true) {
    player.abilityReady = false;
    turn.ability = { ...abilityFor(player.character), phase: 'active' };
    turn.abilityUsed = false;
    if (turn.ability.kind === 'movement') {
      turn.status = 'ability'; turn.finalPos = null; turn.movementSteps = null;
      turn.ability.phase = 'choose'; turn.ability.options = movementOptions(turn);
    }
  }
  if (turn.status !== 'ability') await settleLanding(room, player, group, turn, steps, bank, ctx);
  assets.diceCount = count; group.pending = turn; group.turnsUsed++; group.revision++; player.turnsUsed++;
  return turn.tollReceipt || null;
}
function settleProperty(room, player, group, turn, bank, ctx) {
  if (!economyEnabled(room) || turn.status !== 'question' || !PROPERTY_TILES.includes(turn.finalPos)) return null;
  // A turn settles only its final destination, never the intermediate chance
  // tile or an unconfirmed ability option. Replay returns the saved receipt.
  if (turn.propertySettled) return null;
  turn.propertySettled = true;
  const tileIndex = turn.finalPos, rules = economyRules(room), property = propertyAt(group, tileIndex);
  if (property && property.ownerId !== player.id) {
    const owner = room.data.players.find(person => person.id === property.ownerId && group.memberIds.includes(person.id));
    if (!owner) fail(500, 'stored_data_invalid', '土地持有人資料暫時無法讀取。');
    const required = rules.tolls[property.level];
    const recovery = newRules(room) ? coverToll(room, player, group, required) : {};
    const amount = recovery.waived ? 0 : Math.min(player.coins, required);
    if (!Number.isSafeInteger(required) || !Number.isSafeInteger(amount) || amount < 0
      || !Number.isSafeInteger(owner.coins + amount)
      || !Number.isSafeInteger(assetTotals(room, owner, group).totalAssets + amount)
      || !Number.isSafeInteger((owner.tollsReceived || 0) + amount)
      || !Number.isSafeInteger((player.tollsPaid || 0) + amount)) fail(409, 'balance_limit', '遊戲幣數值已達可處理上限。');
    player.coins -= amount; owner.coins += amount;
    player.tollsPaid = (player.tollsPaid || 0) + amount;
    owner.tollsReceived = (owner.tollsReceived || 0) + amount;
    turn.tollReceipt = { id: `${turn.id}:toll`, type: 'toll', turnId: turn.id,
      playerId: player.id, character: player.character, payeeId: owner.id,
      ...recovery, payeeSeat: owner.seat, tileIndex, level: property.level, required, amount,
      coinsAfter: player.coins, payeeCoinsAfter: owner.coins, at: iso(ctx.now()) };
    if (attackRules(room) && amount > 0) {
      group.recentTolls = [...(group.recentTolls || []), { ...turn.tollReceipt, payerSeat: player.seat }].slice(-8);
    }
    return turn.tollReceipt;
  }
  if (!property && firstLapRequired(room) && !firstLapComplete(player)) {
    turn.landLocked = true;
    return null;
  }
  if (property?.level === rules.maxLevel) return null;
  const action = !property ? 'buy' : property.level === 0 ? 'build' : 'upgrade';
  const base = action === 'buy' ? rules.landPrice : action === 'build' ? rules.housePrice : rules.upgradePrice;
  const cost = action === 'buy' ? base : price(player, 'build', base);
  const owner = property ? room.data.players.find(person => person.id === property.ownerId) : null;
  turn.property = {
    tileIndex, name: bank.find(question => Number(question.tile_id) === tileIndex)?.tile_name || `第 ${tileIndex + 1} 格`,
    ownerId: property?.ownerId || null, ownerSeat: owner?.seat ?? null,
    level: property?.level ?? 0, action, cost, ...(cost < base ? { base } : {}),
    toll: rules.tolls[property?.level ?? 0], canAfford: player.coins >= cost
  };
  turn.status = 'property';
  return null;
}
async function settleLanding(room, player, group, turn, steps, bank, ctx) {
  const assets = assetHolder(room, player, group), rolledPos = mod(turn.fromPos + steps);
  if (turn.blizzard) delete player.blizzardPending;
  advanceLap(room, player, turn, steps);
  turn.movementSteps = steps; turn.rolledPos = rolledPos; turn.finalPos = rolledPos;
  turn.status = 'question'; turn.event = null; turn.choiceTargets = [];
  if (newRules(room) && [5,13,21,29].includes(rolledPos)) {
    drawEvent(room, group, player, turn, ctx.random);
    const event = turn.event;
    if (event.negative && event.targetSeat !== player.seat) {
      const target = room.data.players.find(p => p.seat === event.targetSeat && group.memberIds.includes(p.id));
      if (event.targetStep) {
        // An off-turn retreat changes distance and position only. The victim
        // keeps their own turn and never enters the drawer's landing flow.
        advanceLap(room, target, turn, event.targetStep);
        target.pos = event.toPos;
      }
      target.lastCardHit = { id: turn.id, title: event.title, detail: event.detail, character: event.targetCharacter };
    }
    if (turn.finalPos !== null) advanceLap(room, player, turn, turn.event.step ?? destinationSteps(rolledPos, turn.finalPos));
  } else if ([5, 21].includes(rolledPos)) {
    const index = Math.floor(ctx.random() * 6);
    const events = [
      { type: 'chance', title: '順風旅行', detail: '向前移動3格', step: 3 },
      { type: 'chance', title: '走錯路了', detail: '向後移動2格', step: -2 },
      { type: 'chance', title: '北美特快車', detail: '前往一個國旗挑戰格' },
      { type: 'chance', title: '乘風而行', detail: '前往隨機知識格' },
      { type: 'chance', title: '荒野探險', detail: '前往荒野公園' },
      { type: 'chance', title: '我的旅程', detail: '選擇一個目的地' }
    ];
    turn.event = events[index];
    if (index < 2) turn.finalPos = mod(rolledPos + turn.event.step);
    else if (index < 5) { turn.finalPos = pick(index === 2 ? [8, 16, 24] : index === 3 ? KNOWLEDGE : [17, 18, 19, 20], ctx); turn.event.target = turn.finalPos; }
    else { turn.status = 'choice'; turn.finalPos = null; turn.choiceTargets = shuffled(KNOWLEDGE, ctx).slice(0, 3); }
    if (turn.finalPos !== null)
      advanceLap(room, player, turn, turn.event.step ?? destinationSteps(rolledPos, turn.finalPos));
  } else if ([13, 29].includes(rolledPos)) {
    const event = pick([['閱讀判斷', 'truth'], ['火眼金睛', 'image'], ['北美比一比', 'compare'], ['臺灣連線', 'taiwan'], ['時光旅行', 'history'], ['神祕寶箱', 'random']], ctx);
    turn.event = { type: 'fate', title: event[0], detail: '閱讀資料並完成挑戰', kind: event[1] };
  }
  if (turn.status === 'question') {
    const questionId = chooseQuestion(room, group, bank, ctx, KNOWLEDGE.includes(turn.finalPos) ? turn.finalPos : null, turn.event?.type === 'fate' ? turn.event.kind : null);
    await assignTurnQuestion(room, turn, bank.find(q => q.id === questionId));
  }
  assets.pos = turn.finalPos ?? rolledPos;
  return settleProperty(room, player, group, turn, bank, ctx);
}
function answerResult(question, turn, player, index, correct, reward, duplicateReward) {
  return { turnId: turn.id, questionId: question.id, questionRevision: questionRevision(turn), questionText: question.question, selectedAnswer: question.options[index], firstSelectedIndex: index, firstSelectedAnswer: question.options[index], playerId: player.id, seat: player.seat, stage: turn.stage, correct, selectedIndex: index, correctIndex: question.correct_index, correctAnswer: question.correct_answer, explanation: question.explanation, zhuyin: { correct_answer: question.zhuyin?.correct_answer || null, explanation: question.zhuyin?.explanation || null }, reward, duplicateReward,
    finalized: true, revised: false, revisionCorrect: null, revisionSelectedIndex: null, revisionSelectedAnswer: null, revisionReward: 0, revisionCancelled: false,
    abilityId: turn.ability?.id || null, abilityName: turn.ability?.name || null, abilityUsed: turn.abilityUsed === true,
    ...(turn.lapBonus ? { lapBonus: turn.lapBonus } : {}),
    ...(turn.tollReceipt ? { tollReceipt: clone(turn.tollReceipt) } : {}),
    ...(turn.propertyReceipt ? { propertyReceipt: clone(turn.propertyReceipt) } : {}) };
}
function awardCoins(assets, player, question, reward) {
  if (!Number.isSafeInteger(assets.coins + reward) || !Number.isSafeInteger(assets.totalEarned + reward)) fail(409, 'balance_limit', '遊戲幣數值已達可處理上限。');
  assets.coins += reward; assets.totalEarned += reward;
  if (reward && !player.rewarded.includes(question.id)) player.rewarded.push(question.id);
}
function scoreFirstAnswer(room, player, assets, pending, question, optionIndex, ctx) {
  const correct = optionIndex === question.correct_index, duplicateReward = correct && player.rewarded.includes(question.id), reward = correct && !duplicateReward ? room.rules.reward * (pending.multiplier || 1) : 0;
  awardCoins(assets, player, question, reward);
  player.totalAnswered++; player.answeredThisStage++; if (correct) { player.correctTotal++; player.correctThisStage++; }
  const abilityTriggered = individualAssets(room) ? recordFirstAnswer(player, correct) : false;
  if (!correct && pending.ability?.id === 'jo') countAbilityUse(player, pending);
  const completedAnswer = { ...answerResult(question, pending, player, optionIndex, correct, reward, duplicateReward), abilityTriggered, correctStreakAfter: individualAssets(room) ? abilityFields(player).correctStreak : null, abilityReadyAfter: individualAssets(room) && player.abilityReady === true };
  return { turnId: pending.id, sequence: pending.sequence, stage: room.stage, answeredAt: ctx.now(), coinsAfter: assets.coins, assetMode: individualAssets(room) ? 'individual' : 'shared', completed: true, answer: completedAnswer };
}
function finishTurn(group, answer) {
  group.lastAnswer = answer; group.pending = null; group.turnIndex++; group.revision++;
}
function cancelPendingRevisions(room, reason) {
  for (const group of room.data.groups) {
    if (group.pending?.status !== 'revision') continue;
    const player = room.data.players.find(p => p.id === group.pending.playerId);
    const history = player?.history.find(item => item.turnId === group.pending.id && item.completed === false);
    if (!history) fail(500, 'stored_data_invalid', '修訂作答紀錄暫時無法讀取。');
    history.completed = true;
    Object.assign(history.answer, { finalized: true, revisionCancelled: true, revisionCancelledReason: reason });
    for (const i of peerIndices(room, group, player.id)) {
      const peer = room.data.players[i];
      if (peer.sidePick?.turnId === history.turnId && peer.sidePick.option === history.answer.correctIndex) {
        peer.coins += 2; peer.totalEarned += 2;
      }
    }
    finishTurn(group, history.answer);
  }
}
async function createRoom(request, env, body, ctx) {
  const owner = teacherId(request), details = classDetails(body.classId), capacity = body.capacity ?? details.capacityMax, groupCount = body.groupCount ?? 6;
  if (!integer(capacity, 1, details.capacityMax)) fail(400, 'invalid_capacity', '場次人數上限不符合此班級範圍。');
  if (!integer(groupCount, 1, 40)) fail(400, 'invalid_group_count', '組數需為1至40的整數。');
  if (body.economyEnabled !== undefined && typeof body.economyEnabled !== 'boolean') fail(400, 'invalid_economy_mode', '土地交易設定需為有效的開關。');
  const title = typeof body.title === 'string' ? body.title.trim() : '北美課堂冒險'; if (!title || title.length > 120) fail(400, 'invalid_title', '場次名稱需為1至120字。');
  const rules = validateRules(body.rules), stamp = await signature('create_room', { ...body, title, capacity, groupCount, rules });
  if (body.sidePlay === true && (body.cardEdition !== 158 || !body.economyEnabled || rules.reward !== 10))
    fail(400,'side_rules','旁答場次須使用主答 10 幣的個人資產規則。');
  const previous = await env.DB.prepare('SELECT * FROM classroom_rooms WHERE teacher_id = ? AND create_request_id = ?').bind(owner, body.requestId).first();
  if (previous) { if (previous.create_fingerprint !== stamp) fail(409, 'idempotency_conflict', '同一操作編號不能建立不同場次。'); return json({ ok: true, room: publicRoom(unpack(previous)) }); }
  for (let attempt = 0; attempt < 10; attempt++) {
    const id = ctx.uuid(), code = roomCode(), time = ctx.now(), state = { ...(body.readingSeconds === 15 ? {readingSeconds:15} : {}), ...(body.sidePlay === true ? {sidePlay:true} : {}), ...(capacity > 31 ? {seatLimit: capacity} : {}), assetMode: 'individual', economyEnabled: body.economyEnabled === true, ...(body.economyEnabled && [157, ATTACK_CARD_EDITION].includes(body.cardEdition) ? { cardEdition: body.cardEdition } : {}), players: [], groups: [], teacherMutations: [], groupingSignature: '' };
    try {
      await env.DB.prepare('INSERT INTO classroom_rooms (id, code, teacher_id, title, class_id, capacity, status, stage, group_count, rules_json, state_json, revision, create_request_id, create_fingerprint, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)').bind(id, code, owner, title, body.classId, Math.min(31, capacity), 'lobby', 1, groupCount, JSON.stringify(rules), JSON.stringify(state), body.requestId, stamp, time, time).run();
      return json({ ok: true, room: publicRoom(await byId(env.DB, id)) }, 201);
    } catch (error) {
      const found = await env.DB.prepare('SELECT * FROM classroom_rooms WHERE teacher_id = ? AND create_request_id = ?').bind(owner, body.requestId).first();
      if (found) { if (found.create_fingerprint !== stamp) fail(409, 'idempotency_conflict', '同一操作編號不能建立不同場次。'); return json({ ok: true, room: publicRoom(unpack(found)) }); }
      if (!/unique|constraint/i.test(String(error))) throw error;
    }
  }
  fail(503, 'room_code_unavailable', '暫時無法建立場次，請重試。');
}
const dashboardFields = `id, code, title, teacher_id, class_id, capacity, status, stage, group_count,
  rules_json, revision, created_at, updated_at, ${pruneSQL} AS state_json`;
async function dashboardRoom(db, id, owner) {
  const room = unpack(await db.prepare(`SELECT ${dashboardFields} FROM classroom_rooms WHERE id = ?`).bind(id).first());
  ownedRoom(room, owner);
  return room;
}

// End against the latest row, without replacing the room or racing every
// student's write. A pending Jo revision still requires the full finalizer.
async function endRoom(db, id, owner, body, stamp, ctx) {
  const room = await dashboardRoom(db, id, owner);
  const log = room.data.teacherMutations;
  if (replay(log, body, 'room_action', stamp) || room.status === 'ended') return room;
  if (room.data.groups.some(g => g.pending?.status === 'revision')) return null;
  const prior = JSON.stringify(log);
  remember(log, body, 'room_action', stamp, ctx.now());
  const saved = await db.prepare(`UPDATE classroom_rooms
    SET status='ended', revision=revision+1, updated_at=max(updated_at, ?1),
      state_json=json_set(state_json,'$.teacherMutations',json(?2))
    WHERE id=?3 AND teacher_id=?4 AND status!='ended'
      AND json_extract(state_json,'$.teacherMutations')=?5
      AND NOT EXISTS (SELECT 1 FROM json_each(state_json,'$.groups') AS g
        WHERE json_extract(g.value,'$.pending.status')='revision')
    RETURNING ${dashboardFields}`).bind(ctx.now(),JSON.stringify(log),id,owner,prior).first();
  return saved ? unpack(saved) : null;
}
async function roomAction(request, env, id, body, ctx) {
  const owner = teacherId(request), stamp = await signature('room_action', body);
  if (body.action === 'end') {
    const ended = await endRoom(env.DB, id, owner, body, stamp, ctx);
    if (ended) return json(snapshot(ended, ctx.now()));
  }
  const output = await transact(env.DB, id, ctx, async room => {
    ownedRoom(room, owner);
    if (replay(room.data.teacherMutations, body, 'room_action', stamp)) return { readonly: true };
    const action = body.action;
    if (room.data.readingSeconds === 15) {
      if (action === 'pause') room.data.readPausedAt = ctx.now();
      if (action === 'resume' && room.data.readPausedAt != null) {
        const paused = Math.max(0, ctx.now() - room.data.readPausedAt);
        for (const g of room.data.groups) if (g.pending?.opensAt != null) {
          g.pending.opensAt += paused;
          if (g.pending.sideUntil != null) g.pending.sideUntil += paused;
          g.revision++;
        }
        delete room.data.readPausedAt;
      }
    }
    if (action === 'shuffle_groups') { if (room.status !== 'lobby') fail(409, 'groups_locked', '開局後組別與輪序已固定。'); if (body.groupCount !== undefined) { if (!integer(body.groupCount, 1, 40)) fail(400, 'invalid_group_count', '組數需為1至40。'); room.group_count = body.groupCount; } regroup(room, ctx); }
    else if (action === 'start') {
      if (room.status !== 'lobby') fail(409, 'invalid_room_status', '只有等待中的場次可以開始。');
      if (!room.data.players.length) fail(409, 'no_participants', '請先讓學生加入。');
      if (room.data.groupingSignature !== groupingSignature(room)) regroup(room, ctx);
      if (firstLapRequired(room)) room.data.firstLapRequired = true;
      room.status = 'active';
    }
    else if (action === 'pause') { if (room.status !== 'active') fail(409, 'invalid_room_status', '只有進行中的場次可以暫停。'); room.status = 'paused'; }
    else if (action === 'resume') { if (room.status !== 'paused') fail(409, 'invalid_room_status', '只有暫停的場次可以繼續。'); room.status = 'active'; }
    else if (action === 'end') { cancelPendingRevisions(room, 'room_ended'); room.status = 'ended'; }
    else if (action === 'next_stage') {
      if (!['active', 'paused'].includes(room.status)) fail(409, 'invalid_room_status', individualAssets(room) ? '目前不能開始新段落。' : '目前不能開啟下一局。');
      const remaining = room.data.players.filter(p => individualAssets(room) ? p.answeredThisStage < 1 || room.data.groups.some(g => g.pending?.playerId === p.id) : p.answeredThisStage < 2).map(p => ({ id: p.id, seat: p.seat, answeredThisStage: p.answeredThisStage }));
      if (remaining.length && body.force !== true) fail(409, 'participants_incomplete', individualAssets(room) ? '仍有學生尚未作答，或有進行中的題目；確認後可開始新段落。' : '仍有學生未完成本局，確認後可強制開啟下一局。', { remaining });
      cancelPendingRevisions(room, 'next_stage');
      room.stage++;
      for (const p of room.data.players) { p.turnsUsed = 0; p.answeredThisStage = 0; p.correctThisStage = 0; }
      for (const g of room.data.groups) {
        // A teaching stage can end midway through a v0.15.8 round. Keep its
        // active seat so a full round still includes each group member once.
        if (!attackRules(room)) { g.turnIndex = 0; delete g.joinOffset; }
        g.turnsUsed = 0; g.pending = null; g.lastAnswer = null; g.stage = room.stage; g.revision++;
      }
    } else fail(400, 'invalid_action', '不支援這項教師操作。');
    remember(room.data.teacherMutations, body, 'room_action', stamp, ctx.now()); return {};
  });
  return json(snapshot(output.room, ctx.now()));
}
async function issueRecovery(request, env, id, pid, body, ctx) {
  const owner = teacherId(request), stamp = await signature('recovery', body), code = await recoveryCode(env, id, pid, body.requestId), hash = await digest(code);
  const output = await transact(env.DB, id, ctx, async room => {
    ownedRoom(room, owner); const player = room.data.players.find(p => p.id === pid); if (!player) fail(404, 'player_not_found', '找不到這位學生。');
    if (replay(player.mutations, body, 'recovery', stamp)) { if (player.recovery?.requestId !== body.requestId || !player.recovery.hash) fail(409, 'recovery_used', '這組換機碼已使用或已被取代，請重新產生。'); if (player.recovery.expiresAt <= ctx.now()) fail(410, 'recovery_expired', '換機碼已過期，請重新產生。'); return { readonly: true, expiresAt: player.recovery.expiresAt }; }
    player.recovery = { requestId: body.requestId, hash, expiresAt: ctx.now() + 600000, attempts: 0 }; remember(player.mutations, body, 'recovery', stamp, ctx.now()); return { expiresAt: player.recovery.expiresAt };
  });
  return json({ ok: true, recoveryCode: code, expiresAt: iso(output.result.expiresAt) });
}
async function joinRoom(request, env, code, body, ctx, bank) {
  const initial = await byCode(env.DB, code), details = classDetails(initial.class_id);
  requireClassroomClient(request, initial);
  if (!integer(body.seat, 1, Math.max(initial.capacity, details.seatMax)) || !integer(body.character, 0, 5)) fail(400, 'invalid_student', '座號或角色不正確。');
  const suppliedToken = bearer(request), suppliedHash = suppliedToken ? await digest(suppliedToken) : null, stamp = await signature('join', body);
  const codeValue = typeof body.recoveryCode === 'string' ? body.recoveryCode.trim().toUpperCase() : null;
  const codeHash = codeValue ? await digest(codeValue) : null;
  const newId = ctx.uuid();
  const output = await transact(env.DB, initial.id, ctx, async room => {
    const existing = room.data.players.find(p => p.seat === body.seat);
    if (existing) {
      if (suppliedHash && existing.tokenHash === suppliedHash) return { readonly: true, playerId: existing.id, token: suppliedToken };
      if (existing.tokenRequestId === body.requestId) {
        if (existing.tokenRequestSignature !== stamp) fail(409, 'idempotency_conflict', '同一加入編號不能用於不同內容。');
        const token = await studentToken(env, room.id, existing.id, body.requestId);
        if (existing.tokenHash === await digest(token)) return { readonly: true, playerId: existing.id, token };
      }
      if (!codeHash) fail(409, 'seat_taken', '此座號已有人使用，請使用原裝置或向教師索取換機碼。');
      const recovery = existing.recovery;
      if (!recovery?.hash) fail(409, 'invalid_recovery_code', '換機碼無效或已使用。');
      if (recovery.expiresAt <= ctx.now()) fail(410, 'recovery_expired', '換機碼已過期，請向教師重新索取。');
      if (recovery.attempts >= 5) fail(429, 'recovery_locked', '換機碼嘗試次數過多，請教師重新產生。');
      if (recovery.hash !== codeHash) { recovery.attempts++; return { error: { status: recovery.attempts >= 5 ? 429 : 403, code: recovery.attempts >= 5 ? 'recovery_locked' : 'invalid_recovery_code', message: '換機碼不正確，請確認教師提供的代碼。' } }; }
      const token = await studentToken(env, room.id, existing.id, body.requestId);
      // A projected mutation that read the previous recipient must re-read
      // before publishing a personal update to a replacement device.
      if (room.data.sidePlay) {
        const team = room.data.groups.find(g => g.id === existing.groupId);
        if (team) team.revision++;
      }
      existing.tokenHash = await digest(token); existing.tokenRequestId = body.requestId; existing.tokenRequestSignature = stamp; existing.recovery.hash = null; existing.lastSeen = ctx.now(); return { playerId: existing.id, token };
    }
    if (codeHash) fail(409, 'invalid_recovery_code', '這個座號尚未加入場次，請確認老師提供的座號和換機碼。');
    if (room.status !== 'lobby' && (!individualAssets(room) || !['active','paused'].includes(room.status)))
      fail(409, 'room_started', room.status === 'ended' ? '場次已結束，不能再加入。' : '舊版合作場次開局後不能新增組員。');
    if (room.data.players.length >= room.capacity) fail(409, 'room_full', '場次已達人數上限。');
    const token = await studentToken(env, room.id, newId, body.requestId);
    room.data.players.push({ id: newId, seat: body.seat, character: body.character, groupId: null, ...(individualAssets(room) ? startingAssets() : {}), joinedAt: ctx.now(), lastSeen: ctx.now(), tokenHash: await digest(token), tokenRequestId: body.requestId, tokenRequestSignature: stamp, recovery: null, mutations: [], rewarded: [], history: [], turnsUsed: 0, answeredThisStage: 0, correctThisStage: 0, totalAnswered: 0, correctTotal: 0 });
    if (room.status === 'lobby') regroup(room, ctx);
    else admitLatePlayer(room, room.data.players.at(-1));
    return { playerId: newId, token };
  });
  if (output.result.error) { const error = output.result.error; fail(error.status, error.code, error.message); }
  const player = output.room.data.players.find(p => p.id === output.result.playerId);
  return json({ ok: true, token: output.result.token, state: stateFor(output.room, player, bank, ctx.now()) });
}
// A short-lived capability limits edge waits to a previously authenticated
// seat and view. Only an already-open wait may consume a private delivery.
// Reconnects, expired watches and all mutations still go through D1.
async function watchKey(request, env, hash, stage, groupId) {
  const id = hex(await mac(env, 'turn-key:' + hash + ':' + stage + ':' + groupId));
  return new URL('/__na_edge_turn/' + id, request.url).href;
}
// A committed write can satisfy a live wait without a second D1 read.
// Scope each short-lived packet to one credential, stage and group. Never
// cache raw room data, tokens, watch capabilities or plaintext answers.
const privateDelivery = group => group.memberIds.length <= 6;
async function deliveryKey(env, hash, key) {
  const bits = await mac(env, 'live-delivery-v1:' + hash + ':' + key);
  return crypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['encrypt','decrypt']);
}
async function sendUpdates(request, env, room, actor, group, bank, started, ctx) {
  if (!privateDelivery(group)) {
    const key = await watchKey(request,env,'group:' + room.id,room.stage,group.id);
    return publishTurn(env.turnCache,key,group.revision);
  }
  const peers = room.data.players.filter(p => p.id !== actor.id && group.memberIds.includes(p.id));
  await Promise.allSettled(peers.map(async peer => {
    const key = await watchKey(request,env,'seat:' + peer.tokenHash,room.stage,group.id);
    try {
      const state = stateFor(room,peer,bank,ctx.now());
      const sent = ctx.now();
      const bytes = encoder.encode(JSON.stringify({started,sent,state}));
      if (bytes.length > 98304) throw Error('Use projected read');
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await crypto.subtle.encrypt({name:'AES-GCM',iv},await deliveryKey(env,peer.tokenHash,key),bytes);
      const packet = new Uint8Array(12 + encrypted.byteLength);
      packet.set(iv); packet.set(new Uint8Array(encrypted),12);
      await env.turnCache.put(key,new Response(packet,{headers:{
        'Cache-Control':'public, max-age=3','Content-Type':'application/octet-stream',
        'X-NA-Delivery':String(group.revision)
      }}));
    } catch { await publishTurn(env.turnCache,key,group.revision); }
  }));
}
async function receiveUpdate(env,hash,key,hint,parts,match,waitingSince,ctx) {
  const packet = new Uint8Array(await hint.arrayBuffer());
  if (packet.length < 28 || packet.length > 98332) return null;
  const clear = await crypto.subtle.decrypt({name:'AES-GCM',iv:packet.slice(0,12)},
    await deliveryKey(env,hash,key),packet.subarray(12));
  const {started,sent,state} = JSON.parse(new TextDecoder().decode(clear));
  const age = ctx.now() - sent;
  if (started <= waitingSince || age < 0 || age > 2000 || state.room.status !== 'active' ||
      state.room.id !== parts.roomId || state.player.id !== parts.playerId ||
      state.room.stage !== Number(match[1]) || state.group.id !== match[2] ||
      state.group.revision <= Number(match[3]) || state.group.revision !== Number(hint.headers.get('X-NA-Delivery'))) return null;
  if (state.reading?.remainingMs != null) state.reading.remainingMs = Math.max(0,state.reading.remainingMs-age);
  if (state.side) state.side.remainingMs = Math.max(0,state.side.remainingMs-age);
  return addWatch(state,env,hash);
}
async function addWatch(state, env, hash) {
  const { room, group, player } = state;
  if (!env.turnCache || room.status !== 'active' || !group?.activePlayerId ||
      group.turnPolicy !== 'cyclic-one' || group.activePlayerId === player.id) return state;
  const view = room.stage + ':active:' + group.id + ':' + group.revision;
  const next = group.memberIds[(group.turnIndex + 1) % group.memberIds.length] === player.id;
  const reading = next && ['question','revision'].includes(state.pending?.status);
  const longRead = room.sidePlay && privateDelivery(group) && state.reading?.remainingMs >= 13500;
  const prefix = (longRead ? Date.now() : Math.floor(Date.now() / 60000)) + '.' + (longRead ? 9 : (room.sidePlay ? (privateDelivery(group) ? 6 : 3) : 0) + (reading ? 2 : Number(next)));
  state.watch = prefix + '.' + hex(await mac(env, 'watch:' + hash + ':' + view + ':' + prefix));
  return state;
}
async function watchTurn(request, env, hash, view, parts, started, ctx) {
  const match = /^(\d+):active:(g\d+):(\d+)$/.exec(view);
  const ticket = /^(\d+)\.([0-9])\.([0-9a-f]{64})$/.exec(request.headers.get('X-NA-Watch'));
  if (!env.turnCache || !match || !ticket) return 'off';
  const kind = Number(ticket[2]);
  const age = (kind === 9 ? Date.now() : Math.floor(Date.now() / 60000)) - Number(ticket[1]);
  if (age < 0 || age > (kind === 9 ? 60000 : 1)) return 'expired';
  const prefix = ticket[1] + '.' + ticket[2];
  if (ticket[3] !== hex(await mac(env, 'watch:' + hash + ':' + view + ':' + prefix))) return 'expired';
  const scope = kind >= 6 ? 'seat:' + hash : kind >= 3 ? 'group:' + parts.roomId : hash;
  const key = await watchKey(request, env, scope, match[1], match[2]);
  const cadence = kind === 9 ? readingCadence(age) : kind >= 6 ? (kind === 6 ? 'peer' : 'successor')
    : kind % 3 === 2 ? 'reading' : kind % 3 === 1;
  const hint = await waitForTurn(env.turnCache, key, Number(match[3]), cadence, request.signal);
  if (typeof hint === 'string') return hint;
  if (kind >= 6 && request.headers.get('x-na-classroom-version') === '15') {
    try {
      const state = await receiveUpdate(env,hash,key,hint,parts,match,started,ctx);
      if (state) return state;
    } catch { /* Invalid, unavailable or obsolete packet: authenticate in D1. */ }
  }
  return 'signal';
}
// Issue only the scoring inputs for the current seat. No solutions, history,
// recovery data or credentials leave the server. The signature binds these
// inputs to this player's token. The database still decides who can act.
async function attachAnswerTicket(state, env, hash, room, player, ctx) {
  const g = room.data.groups.find(group => group.id === player.groupId);
  const t = g?.pending;
  if (state.reading?.remainingMs === null || !attackRules(room) || !individualAssets(room) || room.status !== 'active' ||
      t?.status !== 'question' || t.playerId !== player.id || activePlayerId(g) !== player.id ||
      t.ability?.id === 'jo' || t.tollReceipt || t.propertyReceipt || !t.questionRevision) return state;
  const { seat, character, coins, totalEarned, correctStreak, abilityReady, abilityTriggers,
    totalAnswered, answeredThisStage, correctTotal, correctThisStage } = player;
  const payload = JSON.stringify({
    expires: ctx.now() + 300000, pi: room.data.players.indexOf(player), gi: room.data.groups.indexOf(g),
    groupId: g.id, revision: g.revision, turnIndex: g.turnIndex, reward: room.rules.reward,
    ...(room.data.sidePlay ? {peers:peerIndices(room,g,player.id)} : {}),
    previouslyRewarded: player.rewarded.includes(t.questionId),
    player: { seat, character, coins, totalEarned, correctStreak, abilityReady, abilityTriggers,
      totalAnswered, answeredThisStage, correctTotal, correctThisStage },
    turn: { id: t.id, stage: t.stage, sequence: t.sequence, questionRevision: t.questionRevision, opensAt: t.opensAt,
      questionId: t.questionId, multiplier: t.multiplier, lapBonus: t.lapBonus, abilityUsed: t.abilityUsed,
      ability: t.ability && {id:t.ability.id, name:t.ability.name} }
  });
  state.answerTicket = hex(await mac(env, 'answer-v1:' + hash + ':' + payload)) + '.' + payload;
  return state;
}

// Append only the new history entry and deduplication record. Updating leaf
// fields preserves concurrent heartbeats, recovery codes and all other seats.
// The group revision covers movement, card effects, property and wallet changes.
async function submitWithTicket(env, parts, hash, body, stamp, ticket, ctx, bank) {
  if (typeof env.CLASSROOM_SECRET !== 'string' || env.CLASSROOM_SECRET.length < 32 ||
      typeof ticket !== 'string' || ticket.length > 3000 || !/^[a-f0-9]{64}\./.test(ticket) ||
      (body.attempt !== undefined && body.attempt !== 1)) return null;
  const payload = ticket.slice(65);
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.CLASSROOM_SECRET),
    {name:'HMAC',hash:'SHA-256'}, false, ['verify']);
  const tag = Uint8Array.from(ticket.slice(0,64).match(/../g), v => parseInt(v,16));
  if (!await crypto.subtle.verify('HMAC', key, tag, encoder.encode('answer-v1:' + hash + ':' + payload))) return null;
  const proof = JSON.parse(payload), {player, turn} = proof;
  if (proof.expires <= ctx.now() || turn.id !== body.turnId || turn.questionRevision !== body.questionRevision) return null;
  if (turn.opensAt > ctx.now()) fail(409,'reading_locked','請先讀完倒數，再送出答案。');
  const question = bank.find(q => q.id === turn.questionId);
  if (!question || !integer(body.optionIndex, 0, question.options.length - 1) ||
      await digest(JSON.stringify(question)) !== turn.questionRevision) return null;

  player.id = parts.playerId;
  player.rewarded = proof.previouslyRewarded ? [question.id] : [];
  const history = scoreFirstAnswer({data:{assetMode:'individual'}, rules:{reward:proof.reward}},
    player, player, turn, question, body.optionIndex, ctx);
  const answer = history.answer;
  const now = ctx.now(), entries = [];
  remember(entries, body, 'answer', stamp, now);
  const seatPath = seatPaths[proof.pi], groupPath = '$.groups[' + proof.gi + ']';
  const scores = {};
  for (const k of ['coins','totalEarned','correctStreak','abilityReady','abilityTriggers',
    'totalAnswered','answeredThisStage','correctTotal','correctThisStage']) {
    if (player[k] !== undefined) scores[k] = player[k];
  }
  // RETURNING supplies the committed public projection. No preliminary SELECT,
  // no client-predicted turn and no second read for a successful answer.
  const saved = await env.DB.prepare(`UPDATE classroom_rooms SET state_json = json_set(
      ${creditSQL('state_json',proof.peers,'?2',answer.correctIndex)},
      ?1, json_patch(json_remove(json_extract(state_json, ?1), CASE WHEN json_array_length(state_json, ?1 || '.mutations') >= 64
        THEN '$.mutations[0]' ELSE '$.mutations[64]' END), json(?3)),
      ?1 || '.lastSeen', max(?4, json_extract(state_json, ?1 || '.lastSeen')),
      ?1 || '.history[#]', json(?5), ?1 || '.mutations[#]', json(?6),
      ${answer.reward ? "?1 || '.rewarded[#]', ?18," : ""}
      ?2 || '.pending', NULL, ?2 || '.lastAnswer', json(?7),
      ?2 || '.revision', ?8 + 1, ?2 || '.turnIndex', ?9 + 1),
      revision = revision + 1, updated_at = max(updated_at, ?4)
    WHERE id = ?10 AND status = 'active' AND stage = ?11
      AND json_extract(state_json, ?1 || '.id') = ?12
      AND json_extract(state_json, ?1 || '.tokenHash') = ?13
      AND instr(json_extract(state_json, ?1 || '.mutations'), ?14) = 0
      AND json_extract(state_json, ?1 || '.groupId') = ?17
      AND json_extract(state_json, ?2 || '.id') = ?17
      AND json_extract(state_json, ?2 || '.revision') = ?8
      AND json_extract(state_json, ?2 || '.turnIndex') = ?9
      AND json_extract(state_json, ?2 || '.memberIds[' || CAST(?9 % json_array_length(state_json, ?2 || '.memberIds') AS INTEGER) || ']') = ?12
      AND json_extract(state_json, ?2 || '.pending.stage') = ?11
      AND json_extract(state_json, ?2 || '.pending.playerId') = ?12
      AND json_extract(state_json, ?2 || '.pending.status') = 'question'
      AND json_extract(state_json, ?2 || '.pending.id') = ?15
      AND json_extract(state_json, ?2 || '.pending.questionRevision') = ?16
      AND (json_extract(state_json,'$.readingSeconds') IS NULL OR json_extract(state_json,?2||'.pending.opensAt')<=?4)
    RETURNING id, code, title, class_id, capacity, status, stage, group_count, rules_json,
      revision, created_at, updated_at, ${pruneSQL} AS state_json`)
    .bind(seatPath, groupPath, JSON.stringify(scores), now, JSON.stringify(history), JSON.stringify(entries[0]),
      JSON.stringify(answer), proof.revision, proof.turnIndex, parts.roomId, turn.stage, player.id, hash,
      body.requestId, turn.id, turn.questionRevision, proof.groupId, ...(answer.reward ? [question.id] : [])).first();
  if (!saved) return null;
  const room = unpack(saved);
  room[projection] = true;
  room.data.questionSnapshots = { [turn.questionRevision]: question };
  return {room, result:{playerId:player.id, answer}};
}
// Start one shared clock after the actor has displayed the question. No
// timer tick writes to D1. The atomic guard makes reopens and retries safe.
async function beginReading(db, parts, hash, body, now) {
  const {index,groupIndex,turnId,questionRevision:rev}=body;
  if (!integer(index,0,39) || !integer(groupIndex,0,39) || !UUID.test(turnId) ||
      typeof rev !== 'string' || !/^[a-f0-9]{64}$/.test(rev))
    fail(400,'reading_invalid','題目資料不完整。');
  const row=await db.prepare(`UPDATE classroom_rooms SET
    state_json=json_set(state_json,
      ?2||'.pending.opensAt',?3+15000,
      ?2||'.pending.sideUntil',CASE WHEN json_extract(state_json,'$.sidePlay')=1 THEN ?3+20000 ELSE NULL END,
      ?2||'.revision',json_extract(state_json,?2||'.revision')+1),
    revision=revision+1, updated_at=max(updated_at,?3)
    WHERE id=?4 AND status='active' AND json_extract(state_json,'$.readingSeconds')=15
      AND json_extract(state_json,?1||'.id')=?5 AND json_extract(state_json,?1||'.tokenHash')=?6
      AND json_extract(state_json,?1||'.groupId')=json_extract(state_json,?2||'.id')
      AND json_extract(state_json,?2||'.pending.playerId')=?5
      AND json_extract(state_json,?2||'.pending.id')=?7 AND json_extract(state_json,?2||'.pending.stage')=stage
      AND json_extract(state_json,?2||'.pending.questionRevision')=?8
      AND json_extract(state_json,?2||'.pending.status')='question'
      AND json_extract(state_json,?2||'.pending.opensAt') IS NULL
    RETURNING ${dashboardFields},
      json_extract(state_json,'$.questionSnapshots.'||?8) AS current_q,
      json_extract(state_json,'$.questionSnapshots.'||json_extract(state_json,?2||'.lastAnswer.questionRevision')) AS last_q`)
    .bind(seatPaths[index],'$.groups['+groupIndex+']',now,parts.roomId,parts.playerId,hash,turnId,rev).first();
  if (!row) {
    const room = await studentRoom(db,parts.roomId,parts.playerId);
    const player = authenticatePlayer(room,parts,hash);
    const turn = room.data.groups.find(g=>g.id===player.groupId)?.pending;
    if (turn?.id !== turnId || turn.playerId !== player.id || turn.questionRevision !== rev || turn.opensAt == null)
      fail(409,'reading_changed','目前題目已變更，請重新確認進度。');
    return {room,result:{playerId:player.id,replayed:true}};
  }
  const room=unpack(row), group=room.data.groups[groupIndex];
  room[projection]=true;
  room.data.questionSnapshots={ [rev]:JSON.parse(row.current_q) };
  if (row.last_q) room.data.questionSnapshots[group.lastAnswer.questionRevision]=JSON.parse(row.last_q);
  return {room,result:{playerId:parts.playerId}};
}
async function studentRequest(request, env, action, body, ctx, bank, knownView = null) {
  const started = ctx.now();
  const token = bearer(request), parts = tokenParts(token), hash = await digest(token);
  if (action === 'side') return sideAnswer(env.DB, parts, hash, body, ctx.now());
  if (action === 'state') {
    const wake = await watchTurn(request, env, hash, knownView, parts, started, ctx);
    if (typeof wake === 'object') {
      const response = json({ok:true,state:wake});
      response.headers.set('X-NA-Wake','signal');
      return response;
    }
    if (wake === 'cancelled') return new Response(null, { status: 499 });
    let room = await studentRoom(env.DB, parts.roomId, parts.playerId), player = authenticatePlayer(room, parts, hash);
    requireClassroomClient(request, room);
    // A handoff already has a committed turn. Avoid serializing an unrelated
    // heartbeat write before the incoming seat can act. The next roll or
    // regular refresh records presence, still inside the 90s online window.
    const elapsed = ctx.now() - player.lastSeen;
    const group = room.data.groups.find(item => item.id === player.groupId);
    // A watch may expire during the commit. Treat the authoritative transition
    // exactly like a signal, without a heartbeat on the critical path.
    const incoming = wake === 'timeout' && room.status === 'active' && group &&
      activePlayerId(group) === player.id && knownView !== `${room.stage}:active:${group.id}:${group.revision}`;
    // A class returning from sleep can drop all watch tickets at once.
    // A plain refresh still reads the current turn immediately. Give these
    // seats the same staggered presence writes as ordinary watch renewals.
    const staggerPresence = wake === 'timeout' ||
      (wake === 'off' && room.status === 'active' && room.data.sidePlay && group);
    const heartbeatMs = staggerPresence ? 45000 + (player.seat % 6) * 3000 : 30000;
    if (room.status !== 'ended' && wake !== 'signal' && !incoming && elapsed >= heartbeatMs) {
      player.lastSeen = ctx.now();
      if (!await commitStudent(env.DB, room, player, ctx.now(), false)) {
        room = await studentRoom(env.DB, parts.roomId, parts.playerId);
        player = authenticatePlayer(room, parts, hash);
      }
    }
    const reply = value => {
      const response = json(value);
      response.headers.set('X-NA-Wake', wake);
      return response;
    };
    if (knownView && wake !== 'expired') {
      const group = room.data.groups.find(item => item.id === player.groupId);
      // Lobby regrouping can replace a group's membership without advancing its revision.
      const revision = room.status === 'lobby' || !group ? room.revision : `${group.id}:${group.revision}`;
      if (knownView === `${room.stage}:${room.status}:${revision}`) return reply({ ok: true, unchanged: true });
    }
    const state = await addWatch(stateFor(room, player, bank, ctx.now()), env, hash);
    return reply({ ok: true, state: await attachAnswerTicket(state, env, hash, room, player, ctx) });
  }
  // A refreshed/expired ticket must not change the idempotency signature.
  const ticket = action === 'answer' && body.answerTicket;
  if (action === 'answer') delete body.answerTicket;
  const stamp = await signature(action, body);
  const fast = ticket && request.headers.get('x-na-classroom-version') === '15'
    ? await submitWithTicket(env, parts, hash, body, stamp, ticket, ctx, bank) : null;
  const output = action === 'reading' ? await beginReading(env.DB,parts,hash,body,ctx.now())
    : fast || await transact(env.DB, parts.roomId, ctx, async room => {
    const player = authenticatePlayer(room, parts, hash);
    requireClassroomClient(request, room);
    if (replay(player.mutations, body, action, stamp)) { const previous = action === 'answer' ? player.history.find(a => a.turnId === body.turnId) : null; return { readonly: true, replayed: true, playerId: player.id, answer: previous?.completed === false ? null : previous?.answer, transaction: player.mutations.find(entry => entry.id === body.requestId)?.transaction || null }; }
    if (action === 'answer') { const previous = player.history.find(a => a.turnId === body.turnId); if (previous && previous.completed !== false) return { readonly: true, replayed: true, playerId: player.id, answer: previous.answer }; }
    const group = canAct(room, player), assets = assetHolder(room, player, group); let completedAnswer = null, completedTransaction = null;
    if (action === 'roll') {
      if (group.pending) fail(409, 'pending_turn', '請先完成目前的閱讀挑戰。');
      if (!individualAssets(room) && (player.turnsUsed >= 2 || group.turnIndex >= group.memberIds.length * 2)) fail(409, 'turn_limit', '本局的兩次挑戰已完成，請等待教師開啟下一局。');
      if (!integer(body.diceCount, 1, VEHICLES[assets.vehicle])) fail(400, 'invalid_dice_count', '骰子數超過目前載具上限。');
      completedTransaction = await makeTurn(room, player, group, body.diceCount, bank, ctx);
    } else if (action === 'ability') {
      const pending = group.pending;
      if (!individualAssets(room) || !pending || pending.id !== body.turnId || pending.stage !== room.stage || pending.playerId !== player.id) fail(409, 'invalid_turn', '這個能力回合已變更，請重新載入。');
      if (pending.status !== 'ability' || pending.ability?.kind !== 'movement') fail(409, 'ability_unavailable', '目前沒有待選擇的移動能力。');
      if (body.action === 'reroll') {
        if (pending.ability.id !== 'tom') fail(400, 'invalid_ability_action', '這位角色沒有重擲能力。');
        if (pending.ability.reroll) fail(409, 'ability_already_rolled', '這次已經重擲一顆骰子，請選擇要保留的點數。');
        if (!integer(body.dieIndex, 0, pending.faces.length - 1)) fail(400, 'invalid_die', '請選擇其中一顆骰子。');
        pending.ability.reroll = { dieIndex: body.dieIndex, original: pending.faces[body.dieIndex], newValue: 1 + Math.floor(ctx.random() * 6) };
        pending.ability.phase = 'rerolled'; pending.ability.options = movementOptions(pending);
        countAbilityUse(player, pending);
      } else if (body.action === 'choose') {
        const choice = movementOptions(pending).find(option => option.id === body.choice);
        if (!choice) fail(400, 'invalid_ability_choice', '請從這次能力提供的選項中選擇。');
        if (!['original', 'normal', 'forward'].includes(choice.id)) countAbilityUse(player, pending);
        pending.ability.selectedChoice = choice.id;
        pending.ability.phase = pending.abilityUsed ? 'applied' : 'declined';
        pending.faces = choice.faces.slice(); pending.total = choice.faces.reduce((sum, value) => sum + value, 0);
        completedTransaction = await settleLanding(room, player, group, pending, choice.steps, bank, ctx);
      } else fail(400, 'invalid_ability_action', '角色能力操作不正確。');
      group.revision++;
    } else if (action === 'destination') {
      const pending = group.pending;
      if (!pending || pending.id !== body.turnId || pending.stage !== room.stage || pending.playerId !== player.id) fail(409, 'invalid_turn', '這個回合已變更，請重新載入。');
      if (pending.status !== 'choice' || !pending.choiceTargets.includes(body.destination)) fail(400, 'invalid_destination', '請從機會卡提供的目的地中選擇。');
      advanceLap(room, player, pending, destinationSteps(pending.rolledPos, body.destination));
      pending.finalPos = body.destination; pending.event.target = body.destination; pending.status = 'question';
      const questionId = chooseQuestion(room, group, bank, ctx, body.destination);
      await assignTurnQuestion(room, pending, bank.find(q => q.id === questionId));
      assets.pos = body.destination;
      completedTransaction = settleProperty(room, player, group, pending, bank, ctx);
      group.revision++;
    } else if (action === 'property') {
      if (!economyEnabled(room)) fail(409, 'economy_unavailable', '這個場次沒有開啟土地交易。');
      const pending = group.pending;
      if (!pending || pending.id !== body.turnId || pending.stage !== room.stage || pending.playerId !== player.id) fail(409, 'invalid_turn', '這個土地回合已變更，請重新載入。');
      if (pending.status !== 'property' || !pending.property) fail(409, 'property_unavailable', '目前沒有待確認的土地交易。');
      const offer = pending.property;
      if (!['buy', 'build', 'upgrade', 'skip'].includes(body.action)) fail(400, 'invalid_property_action', '土地操作不正確。');
      if (body.action !== 'skip') {
        if (body.action !== offer.action) fail(409, 'property_action_mismatch', '請選擇目前可進行的土地操作。');
        if (body.action === 'buy' && firstLapRequired(room) && !firstLapComplete(player))
          fail(409, 'first_lap_required', '完成自己的第一圈後才可購買土地。');
        const property = propertyAt(group, offer.tileIndex), rules = economyRules(room);
        if (!PROPERTY_TILES.includes(offer.tileIndex) || offer.tileIndex !== pending.finalPos) fail(409, 'property_unavailable', '目前落點不開放土地交易。');
        if (body.action === 'buy' ? Boolean(property) : !property || property.ownerId !== player.id || property.level !== (body.action === 'build' ? 0 : 1)) fail(409, 'property_changed', '土地狀態已更新，請重新載入。');
        const cost = body.action === 'buy' ? rules.landPrice : price(player,'build', body.action === 'build' ? rules.housePrice : rules.upgradePrice);
        if (assets.coins < cost) fail(409, 'insufficient_coins', '遊戲幣不足。', { required: cost, coins: assets.coins });
        assets.coins -= cost;
        group.properties ||= {};
        if (body.action === 'buy') group.properties[offer.tileIndex] = { ownerId: player.id, level: 0, invested: cost };
        else {
          if (newRules(room)) {
            (property.floors ||= []).push(cost);
            if (player.perks) delete player.perks.build;
          }
          property.level++; property.invested += cost;
        }
        const bought = propertyAt(group, offer.tileIndex);
        completedTransaction = { id: `${pending.id}:property`, type: { buy: 'landPurchase', build: 'houseBuild', upgrade: 'houseUpgrade' }[body.action],
          turnId: pending.id, playerId: player.id, character: player.character,
          tileIndex: offer.tileIndex, level: bought.level, amount: cost, coinsAfter: assets.coins, at: iso(ctx.now()) };
        pending.propertyReceipt = clone(completedTransaction);
      }
      delete pending.property;
      pending.status = 'question'; group.revision++;
    } else if (action === 'answer') {
      const pending = group.pending;
      if (!pending || pending.id !== body.turnId || pending.stage !== room.stage || pending.playerId !== player.id) fail(409, 'invalid_turn', '這個回合已結束或被教師切換。');
      if (pending.status === 'property') fail(409, 'property_required', '請先確認土地操作或略過，再開始閱讀挑戰。');
      if (!['question', 'revision'].includes(pending.status)) fail(409, 'destination_required', '請先完成移動能力及目的地選擇。');
      if (body.questionRevision !== questionRevision(pending)) fail(409, 'question_version_mismatch', '題目版本已更新，請重新整理頁面後再作答；本次尚未計分。');
      if (pending.status === 'question' && room.data.readingSeconds === 15 &&
          (pending.opensAt == null || pending.opensAt > ctx.now()))
        fail(409,'reading_locked','請等待閱讀倒數結束。若看不到倒數，請重新整理頁面。');
      const question = storedQuestion(room, pending);
      if (!integer(body.optionIndex, 0, question.options.length - 1)) fail(400, 'invalid_option', '作答選項不正確。');
      if (pending.status === 'revision') {
        if (body.attempt !== 2) fail(409, 'revision_required', '首次作答已保存，請使用這次修訂機會送出答案。');
        const history = player.history.find(item => item.turnId === pending.id && item.completed === false);
        if (!history || !pending.firstAttempt || pending.ability?.id !== 'jo') fail(500, 'stored_data_invalid', '修訂作答紀錄暫時無法讀取。');
        const correct = body.optionIndex === question.correct_index, duplicateReward = correct && player.rewarded.includes(question.id);
        // Coins are integers. An odd base reward rounds down for the revision.
        const reward = correct && !duplicateReward ? Math.floor(room.rules.reward * (pending.multiplier || 1) / 2) : 0;
        awardCoins(assets, player, question, reward);
        player.revisionAttempts = abilityFields(player).revisionAttempts + 1;
        if (correct) player.revisionCorrect = abilityFields(player).revisionCorrect + 1;
        completedAnswer = { ...history.answer, finalized: true, revised: true, revisionCorrect: correct, revisionSelectedIndex: body.optionIndex, revisionSelectedAnswer: question.options[body.optionIndex], revisionReward: reward, reward, duplicateReward, revisionCancelled: false };
        Object.assign(history, { completed: true, revisedAt: ctx.now(), coinsAfter: assets.coins, answer: completedAnswer });
        finishTurn(group, completedAnswer);
      } else {
        if (body.attempt !== undefined && body.attempt !== 1) fail(400, 'invalid_attempt', '這一題尚未開啟修訂機會。');
        const history = scoreFirstAnswer(room, player, assets, pending, question, body.optionIndex, ctx);
        completedAnswer = history.answer;
        player.history.push(history);
        if (!completedAnswer.correct && pending.ability?.id === 'jo') {
          pending.firstAttempt = { selectedIndex: body.optionIndex, selectedAnswer: question.options[body.optionIndex], answeredAt: ctx.now() };
          pending.status = 'revision'; pending.ability.phase = 'revision';
          history.completed = false; completedAnswer.finalized = false;
          completedAnswer = null; group.revision++;
        } else finishTurn(group, completedAnswer);
      }
    } else if (action === 'sell') {
      if (!newRules(room) || group.pending) fail(409, 'bank_unavailable', '請在自己擲骰前辦理變現。');
      const item = quotes(room,player,group).find(x => x.key === body.item && x.amount === body.amount && x.amount > 0);
      if (!item || body.revision !== group.revision) fail(409, 'quote_expired', '資產明細已變更，請重新確認。');
      sell(player,group,item);
      group.revision++;
      completedTransaction = { id:body.requestId + ':sale', type:'sale', playerId:player.id, ...item, coinsAfter:player.coins, at:iso(ctx.now()) };
    } else if (action === 'vehicle') {
      if (group.pending) fail(409, 'pending_turn', '請先完成閱讀挑戰再換車。');
      if (!Object.hasOwn(VEHICLES, body.vehicle)) fail(400, 'invalid_vehicle', '載具不正確。');
      const previousVehicle = assets.vehicle; let cost = 0;
      if (body.action === 'purchase') {
        if (assets.ownedVehicles.includes(body.vehicle)) fail(409, 'already_owned', '已擁有這台載具。');
        if (body.vehicle === 'jeep' && !assets.ownedVehicles.includes('snowmobile')) fail(409, 'vehicle_locked', '請先取得雪地摩托車。');
        cost = price(player,'vehicle',body.vehicle === 'snowmobile' ? room.rules.snowmobilePrice : room.rules.jeepPrice);
        if (assets.coins < cost) fail(409, 'insufficient_coins', '遊戲幣不足。', { required: cost, coins: assets.coins });
        if (newRules(room)) {
          (player.vehiclePaid ||= {})[body.vehicle] = cost;
          if (player.perks) delete player.perks.vehicle;
        }
        assets.coins -= cost; assets.ownedVehicles.push(body.vehicle); assets.vehicle = body.vehicle;
      } else if (body.action === 'equip') { if (!assets.ownedVehicles.includes(body.vehicle)) fail(409, 'vehicle_not_owned', '尚未擁有這台載具。'); assets.vehicle = body.vehicle; }
      else fail(400, 'invalid_action', '換車操作不正確。');
      assets.diceCount = Math.min(assets.diceCount, VEHICLES[assets.vehicle]); group.revision++;
      if (body.action === 'purchase' || previousVehicle !== assets.vehicle) completedTransaction = {
        id: `${body.requestId}:vehicle`, type: body.action === 'purchase' ? 'vehiclePurchase' : 'vehicleEquip',
        playerId: player.id, character: player.character, vehicle: assets.vehicle,
        amount: cost, coinsAfter: assets.coins, at: iso(ctx.now())
      };
    } else fail(404, 'not_found', '找不到這個API。');
    if (!room.data.readingSeconds && room.data.sidePlay && group.pending?.status === 'question' && !group.pending.sideUntil)
      group.pending.sideUntil = ctx.now() + 20000;
    player.lastSeen = ctx.now(); remember(player.mutations, body, action, stamp, ctx.now(), completedTransaction); return { playerId: player.id, answer: completedAnswer, transaction: completedTransaction };
  }, parts.playerId);
  // A retry can refer to a question that is no longer on the board.
  if (output.result.replayed && output.result.answer && !output.room.data.questionSnapshots?.[questionRevision(output.result.answer)]) {
    output.room = await byId(env.DB, parts.roomId);
    authenticatePlayer(output.room, parts, hash);
  }
  const player = output.room.data.players.find(p => p.id === output.result.playerId), result = { ok: true, state: stateFor(output.room, player, bank, ctx.now()), replayed: output.result.replayed === true, transaction: output.result.transaction || null };
  if (action === 'answer') result.lastAnswer = publicAnswer(output.room, output.result.answer);
  const group = result.state.group;
  if (result.state.room.sidePlay && env.turnCache && env.waitUntil && !result.replayed &&
      group?.memberIds.length > 1 && (action === 'answer' || (result.state.pending?.status === 'question' && result.state.reading?.remainingMs !== null))) {
    env.waitUntil(sendUpdates(request, env, output.room, player, group, bank, started, ctx).catch(() => {}));
  } else if (env.turnCache && env.waitUntil && result.lastAnswer && !result.replayed && !result.state.pending &&
      group?.turnPolicy === 'cyclic-one' && group.activePlayerId !== player.id) {
    const incoming = output.room.data.players.find(p => p.id === group.activePlayerId);
    if (incoming) env.waitUntil(watchKey(request, env, incoming.tokenHash, output.room.stage, group.id)
      .then(key => publishTurn(env.turnCache, key, group.revision)).catch(() => {}));
  }
  await addWatch(result.state, env, hash);
  await attachAnswerTicket(result.state, env, hash, output.room, player, ctx);
  return json(result);
}
function csvCell(value) { let text = String(value ?? ''); if (/^[=+@\-\t\r]/.test(text)) text = "'" + text; return '"' + text.replaceAll('"', '""') + '"'; }
function playerHistory(room, player) {
  return player.history.slice().sort((a, b) => b.answeredAt - a.answeredAt || b.stage - a.stage || b.sequence - a.sequence).map(history => {
    const answer = clone(history.answer), question = storedQuestion(room, answer);
    delete answer.question;
    answer.questionText ??= question.question;
    answer.selectedAnswer ??= question.options[answer.selectedIndex];
    answer.firstSelectedIndex ??= answer.selectedIndex;
    answer.firstSelectedAnswer ??= answer.selectedAnswer;
    return { ...answer, sequence: history.sequence, answeredAt: iso(history.answeredAt), revisedAt: history.revisedAt ? iso(history.revisedAt) : null, coinsAfter: history.coinsAfter, status: history.completed === false ? 'revision' : 'complete' };
  });
}
function exportCsv(room, bank) {
  const columns = ['班級座號', '座號', '組別', '局數', '組內回合', '題號', '題目', '學生作答', '正確答案', '正誤', '獲得遊戲幣', individualAssets(room) ? '答題後個人餘額' : '答題後組內餘額', '作答時間', '修訂作答', '修訂正誤', '修訂獎金', '修訂狀態', '修訂時間', '角色能力', '本題使用能力', '本題解鎖能力', '作答後連對'];
  const records = room.data.players.flatMap(p => p.history.map(h => ({ p, h }))).sort((a, b) => a.h.answeredAt - b.h.answeredAt);
  const lines = [columns.map(csvCell).join(',')];
  for (const { p, h } of records) {
    const a = h.answer, q = storedQuestion(room, a), group = room.data.groups.find(g => g.id === p.groupId);
    const revisionStatus = h.completed === false ? '等待修訂' : a.revisionCancelled ? '修訂已取消（首次作答保留）' : a.revised ? '已修訂' : '未修訂';
    lines.push([String(room.class_id) + String(p.seat).padStart(2, '0'), p.seat, group?.name || '', h.stage, h.sequence, a.questionId, a.questionText ?? q.question, a.selectedAnswer ?? q.options[a.selectedIndex], a.correctAnswer, a.correct ? '正確' : '錯誤', a.reward, h.coinsAfter, iso(h.answeredAt), a.revisionSelectedAnswer, typeof a.revisionCorrect === 'boolean' ? a.revisionCorrect ? '正確' : '錯誤' : '', a.revisionReward ?? '', revisionStatus, h.revisedAt ? iso(h.revisedAt) : '', a.abilityName || '', a.abilityId ? a.abilityUsed ? '是' : '否' : '', a.abilityTriggered === undefined ? '' : a.abilityTriggered ? '是' : '否', a.correctStreakAfter ?? ''].map(csvCell).join(','));
  }
  return new Response('\ufeff' + lines.join('\r\n'), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="classroom-${room.code}.csv"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
}

export async function handleApi(request, env, bank, options = {}) {
  try {
    const url = new URL(request.url), origin = request.headers.get('origin');
    if (origin && origin !== url.origin) fail(403, 'origin_forbidden', '此來源不可操作課堂API。');
    const path = url.pathname.replace(/\/+$/, ''), method = request.method.toUpperCase(), ctx = context(options);
    if (path === '/api/me' && method === 'GET') {
      const id = request.headers.get('oai-authenticated-user-id')?.trim();
      return json(id ? { ok: true, authenticated: true, user: { id, displayName: '教師' },
        ...((env?.TEACHER_ALLOWED_EMAILS || env?.RECESS_TEACHER_EMAIL)?.trim() ? { teacher: recessTeacherAllowed(request, env) } : {})
      } : { ok: true, authenticated: false });
    }
    if (/^\/api\/(?:teacher\/)?recess(?:\/|$)/.test(path)) {
      return await handleRecess(request, env, bank, { path, url, method, now: ctx.now(), readBody, classDetails, fail, json, UUID });
    }
    if (!env?.DB?.prepare) fail(503, 'database_unavailable', '課堂資料服務尚未連線。');
    if (!Array.isArray(bank) || !bank.length) fail(503, 'question_bank_unavailable', '題庫尚未可用。');
    if (path.startsWith('/api/teacher/')) teacherId(request);
    const body = method === 'POST' ? await readBody(request) : null;
    if (path === '/api/teacher/rooms' && method === 'GET') { const result = await env.DB.prepare(`SELECT id, code, title, class_id, capacity, status, stage, group_count, rules_json,
      revision, created_at, updated_at, json_array_length(state_json, '$.groups') AS actual_groups,
      json_object('players',json('[]'),'groups',json('[]'),'assetMode',json_extract(state_json,'$.assetMode'),
        'readingSeconds',json_extract(state_json,'$.readingSeconds'),'sidePlay',json_extract(state_json,'$.sidePlay'),'seatLimit',json_extract(state_json,'$.seatLimit'),'cardEdition',json_extract(state_json,'$.cardEdition'),
        'economyEnabled',json(CASE WHEN json_extract(state_json,'$.economyEnabled') THEN 'true' ELSE 'false' END),
        'firstLapRequired',json(CASE WHEN json_extract(state_json,'$.firstLapRequired') THEN 'true' ELSE 'false' END)) AS state_json
      FROM classroom_rooms WHERE teacher_id = ? ORDER BY created_at DESC`).bind(teacherId(request)).all(); return json({ ok: true, rooms: rows(result).map(row => publicRoom(unpack(row))) }); }
    if (path === '/api/teacher/rooms' && method === 'POST') return await createRoom(request, env, body, ctx);
    let match;
    if ((match = path.match(/^\/api\/teacher\/rooms\/([^/]+)$/)) && method === 'GET') { const room = await dashboardRoom(env.DB, match[1], teacherId(request)); return json(snapshot(room, ctx.now())); }
    if ((match = path.match(/^\/api\/teacher\/rooms\/([^/]+)\/action$/)) && method === 'POST') return await roomAction(request, env, match[1], body, ctx);
    if ((match = path.match(/^\/api\/teacher\/rooms\/([^/]+)\/players\/([^/]+)\/history$/)) && method === 'GET') { const room = await byId(env.DB, match[1]); ownedRoom(room, teacherId(request)); const player = room.data.players.find(p => p.id === match[2]); if (!player) fail(404, 'player_not_found', '找不到這位學生。'); return json({ ok: true, roomId: room.id, playerId: player.id, records: playerHistory(room, player) }); }
    if ((match = path.match(/^\/api\/teacher\/rooms\/([^/]+)\/players\/([^/]+)\/recovery$/)) && method === 'POST') return await issueRecovery(request, env, match[1], match[2], body, ctx);
    if ((match = path.match(/^\/api\/teacher\/rooms\/([^/]+)\/export$/)) && method === 'GET') { const room = await byId(env.DB, match[1]); ownedRoom(room, teacherId(request)); return exportCsv(room, bank); }
    if ((match = path.match(/^\/api\/rooms\/([^/]+)\/info$/)) && method === 'GET') { const room = await byCode(env.DB, match[1]); return json({ ok: true, room: publicRoom(room), joined: room.data.players.length }); }
    if ((match = path.match(/^\/api\/rooms\/([^/]+)\/join$/)) && method === 'POST') return await joinRoom(request, env, match[1], body, ctx, bank);
    if ((match = path.match(/^\/api\/student\/(state|roll|destination|ability|answer|side|reading|vehicle|property|sell)$/)) && ((match[1] === 'state' && method === 'GET') || (match[1] !== 'state' && method === 'POST'))) return await studentRequest(request, env, match[1], body, ctx, bank, url.searchParams.get('view'));
    fail(404, 'not_found', '找不到這個API。');
  } catch (error) {
    if (error instanceof ApiError) return json({ ok: false, error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } }, error.status);
    if (typeof options.onError === 'function') options.onError(error);
    return json({ ok: false, error: { code: 'internal_error', message: '課堂服務暫時無法完成操作，請保留頁面並重試。' } }, 500);
  }
}
