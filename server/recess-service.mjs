// The classroom router supplies origin, byte-limit, request ID and class validation.
const encoder = new TextEncoder();
const iso = ms => new Date(ms).toISOString();
const validInt = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;

export function recessTeacherAllowed(request, env) {
  const id = request.headers.get('oai-authenticated-user-id')?.trim();
  const email = request.headers.get('oai-authenticated-user-email')?.trim().toLowerCase();
  const owners = String(env?.TEACHER_ALLOWED_EMAILS || env?.RECESS_TEACHER_EMAIL || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
  return Boolean(id && email && owners.includes(email));
}

async function ticketKey(env, fail) {
  if (typeof env.CLASSROOM_SECRET !== 'string' || env.CLASSROOM_SECRET.length < 32)
    fail(503, 'server_configuration', '下課同步服務尚未完成設定。');
  return crypto.subtle.importKey('raw', encoder.encode(env.CLASSROOM_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
const signed = (student, session, expiry) => encoder.encode(`recess-session:${student}:${session}:${expiry}`);
async function createTicket(key, body, now) {
  const expiry = now + 7 * 86400000;
  const mac = await crypto.subtle.sign('HMAC', key, signed(body.studentId, body.sessionId, expiry));
  const hex = Array.from(new Uint8Array(mac), n => n.toString(16).padStart(2, '0')).join('');
  return `nr1.${body.studentId}.${body.sessionId}.${expiry}.${hex}`;
}
async function validTicket(key, body, now) {
  const parts = typeof body.ticket === 'string' ? body.ticket.split('.') : [];
  if (parts.length !== 5 || parts[0] !== 'nr1' || parts[1] !== body.studentId || parts[2] !== body.sessionId ||
      !/^\d{13}$/.test(parts[3]) || Number(parts[3]) <= now || !/^[a-f0-9]{64}$/.test(parts[4])) return false;
  const mac = Uint8Array.from(parts[4].match(/../g), b => parseInt(b, 16));
  return crypto.subtle.verify('HMAC', key, mac, signed(parts[1], parts[2], parts[3]));
}

// Stable per student/game/event/roll, independent of ticket renewal and time.
// This authorizes an extra question; the existing browser still owns board movement.
async function bonusPlan(key, studentId, sessionId) {
  const entries = await Promise.all(['chance', 'fate'].map(async kind => [kind,
    await Promise.all([1, 2].map(async round => {
      const input = encoder.encode(`recess-bonus:${studentId}:${sessionId}:${kind}:${round}`);
      const mac = await crypto.subtle.sign('HMAC', key, input);
      return new DataView(mac).getUint32(0, false) % 7 === 0;
    }))
  ]));
  return Object.fromEntries(entries);
}

function bonusSource(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !validInt(value.round, 1, 2)) return null;
  const tiles = value.kind === 'chance' ? [5, 21] : value.kind === 'fate' ? [13, 29] : [];
  if (!tiles.includes(value.tile)) return null;
  return { kind: value.kind, round: value.round, tile: value.tile };
}

function storedBonus(row) {
  return row.source === 'answer' && row.round === null
    ? bonusSource({ kind: row.bonus_kind, round: row.bonus_round, tile: row.bonus_tile }) : null;
}

async function summary(db, studentId) {
  const row = await db.prepare(`SELECT
    (SELECT COUNT(*) FROM recess_points WHERE student_id = ?1) AS total,
    (SELECT reset_at FROM recess_resets WHERE student_id = ?1) AS reset_at,
    (SELECT version FROM recess_resets WHERE student_id = ?1) AS reset_version`).bind(studentId).first();
  return { studentId, total: row.total, ...(row.reset_at && { resetAt: row.reset_at, resetVersion: row.reset_version }) };
}

// A live answer always contributes an attempt. Imported points never create
// fictitious attempts or replace the original credit for an already solved question.
function statements(db, event) {
  const { key, student, q, source, session, round, selected, correct, at, received, bonus = null } = event;
  const legacy = source === 'legacy';
  // Check the reset and bonus prerequisites inside the same batch as the credit.
  const bonusConditions = bonus ? `AND
      (SELECT COUNT(DISTINCT round) FROM recess_records
        WHERE student_id=? AND session_id=? AND source='answer' AND round IN (1,2))=2
      AND NOT EXISTS (SELECT 1 FROM recess_records
        WHERE student_id=? AND session_id=? AND source='answer' AND round IN (1,2) AND question_id=?)` : '';
  const bonusBindings = bonus ? [student.id, session, student.id, session, q.id] : [];
  const insert = db.prepare(`INSERT INTO recess_records
      (event_key, student_id, class_id, seat, session_id, round, question_id, tile_name, question_json,
       selected_index, correct, source, recorded_at, received_at, bonus_kind, bonus_round, bonus_tile)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE (? = 0 OR NOT EXISTS (SELECT 1 FROM recess_points WHERE student_id=? AND question_id=?))
      AND NOT EXISTS (SELECT 1 FROM recess_resets WHERE student_id=? AND (?=1 OR reset_at>=?))
      ${bonusConditions}
      ON CONFLICT(event_key) DO NOTHING`)
    .bind(key, student.id, student.classId, student.seat, session, round, q.id, q.tile_name,
      JSON.stringify(q), selected, correct, source, at, received, bonus?.kind ?? null, bonus?.round ?? null,
      bonus?.tile ?? null, Number(legacy), student.id, q.id, student.id, Number(legacy), at, ...bonusBindings);
  const credit = db.prepare(`INSERT INTO recess_points (student_id, question_id, record_id)
      SELECT student_id, question_id, id FROM recess_records WHERE event_key=? AND (correct=1 OR source='legacy')
      ON CONFLICT(student_id, question_id) DO NOTHING`).bind(key);
  return [insert, credit];
}

async function students(db) {
  const { results } = await db.prepare(`WITH activity AS (
    SELECT student_id, class_id, seat, COUNT(correct) AS attempts, COALESCE(SUM(correct),0) AS correct,
      COUNT(DISTINCT session_id) AS plays, MAX(recorded_at) AS last_at
    FROM recess_records GROUP BY student_id, class_id, seat
  ), earned AS (
    SELECT p.student_id, COUNT(*) AS points, SUM(CASE WHEN r.source='legacy' THEN 1 ELSE 0 END) AS legacy_points
    FROM recess_points p JOIN recess_records r ON r.id=p.record_id GROUP BY p.student_id
  ) SELECT a.student_id AS studentId, a.class_id AS classId, a.seat, a.attempts, a.correct,
      a.plays, a.last_at AS lastAt, COALESCE(e.points,0) AS points, COALESCE(e.legacy_points,0) AS legacyPoints
    FROM activity a LEFT JOIN earned e ON e.student_id=a.student_id ORDER BY a.class_id,a.seat`).all();
  return results;
}

async function clearStudents(db, requestId, studentIds, now, fail) {
  const selection = JSON.stringify(studentIds.sort());
  // Apply each teacher action once, including when a success response was lost.
  // Removing credits before their source rows also preserves the foreign key.
  const pending = `EXISTS (SELECT 1 FROM recess_clear_requests
    WHERE request_id=?1 AND student_ids=?2 AND applied=0)`;
  const selected = 'student_id IN (SELECT value FROM json_each(?2))';
  const result = await db.batch([
    db.prepare('INSERT INTO recess_clear_requests (request_id, student_ids) VALUES (?, ?) ON CONFLICT DO NOTHING')
      .bind(requestId, selection),
    db.prepare(`INSERT INTO recess_resets (student_id, reset_at, version)
      SELECT value, ?3, 1 FROM json_each(?2) WHERE ${pending}
      ON CONFLICT(student_id) DO UPDATE SET reset_at=MAX(reset_at, excluded.reset_at), version=version+1`)
      .bind(requestId, selection, now),
    db.prepare(`DELETE FROM recess_points WHERE ${selected} AND ${pending}`).bind(requestId, selection),
    db.prepare(`DELETE FROM recess_records WHERE ${selected} AND ${pending}`).bind(requestId, selection),
    db.prepare('UPDATE recess_clear_requests SET applied=1 WHERE request_id=? AND student_ids=?')
      .bind(requestId, selection),
    db.prepare('SELECT student_ids FROM recess_clear_requests WHERE request_id=?').bind(requestId)
  ]);
  if (result.at(-1).results[0]?.student_ids !== selection)
    fail(409, 'idempotency_conflict', '這次操作的學生名單已變更，請重新選取。');
}

export async function handleRecess(request, env, bank, api) {
  const { path, method, url, now, readBody, classDetails, fail, json, UUID } = api;
  const allowed = recessTeacherAllowed(request, env);
  if (path.startsWith('/api/teacher/')) {
    if (!request.headers.get('oai-authenticated-user-id')?.trim()) fail(401, 'teacher_auth_required', '請先登入教師帳號。');
    if (!(env?.TEACHER_ALLOWED_EMAILS || env?.RECESS_TEACHER_EMAIL)?.trim()) fail(503, 'teacher_configuration', '下課紀錄的教師權限尚未完成設定。');
    if (!allowed) fail(403, 'teacher_forbidden', '這個帳號沒有查看下課紀錄的權限。');
  }
  if (method === 'GET' && path === '/api/recess/status') return json({ ok: true, canImport: allowed });
  const db = env?.DB;
  if (!db?.prepare) fail(503, 'database_unavailable', '下課紀錄服務尚未連線。');
  const body = method === 'POST' ? await readBody(request) : null;
  const received = iso(now);
  function studentFor(id) {
    if (typeof id !== 'string' || !/^\d{5}$/.test(id)) fail(400, 'invalid_student', '請使用有效的班級與座號。');
    const classId = Number(id.slice(0,3)), seat = Number(id.slice(3));
    const { seatMax, level } = classDetails(classId);
    if (!validInt(seat, 1, seatMax)) fail(400, 'invalid_student', '座號超出學校範圍。');
    return { id, classId, seat, level };
  }
  function questionFor(id, student) {
    if (!Array.isArray(bank) || !bank.length) fail(503, 'question_bank_unavailable', '暫時無法使用題庫。');
    const q = bank.find(item => item.id === id);
    if (!q || q.level !== student.level) fail(400, 'invalid_question', '題目不在這個年級的正式題庫內。');
    return q;
  }
  function stamp(value, required) {
    const ms = typeof value === 'string' ? Date.parse(value) : NaN;
    if (!Number.isFinite(ms) || ms < Date.UTC(2000, 0, 1) || ms > now + 86400000) {
      if (!required) return null;
      fail(400, 'invalid_time', '作答時間無效，請確認裝置日期與時間。');
    }
    return iso(ms);
  }

  if (body && (path === '/api/recess/session' || path === '/api/recess/answer')) {
    const student = studentFor(body.studentId);
    if (typeof body.sessionId !== 'string' || !UUID.test(body.sessionId)) fail(400, 'invalid_session', '遊戲編號無效。');
    const signingKey = await ticketKey(env, fail);
    if (path === '/api/recess/session') {
      return json({ ok: true, ticket: await createTicket(signingKey, body, now), summary: await summary(db, student.id),
        bonusPlan: await bonusPlan(signingKey, student.id, body.sessionId) });
    }
    if (!await validTicket(signingKey, body, now)) fail(401, 'invalid_ticket', '同步憑證已失效，請重新連線。');
    const { round, sessionId: session, selectedIndex: selected } = body;
    if (!validInt(round, 1, 3)) fail(400, 'invalid_round', '每局有兩題基本題，抽到加碼時最多再答一題。');
    if (round !== 3 && body.bonus != null) fail(400, 'invalid_bonus', '基本題不能附加加碼來源。');
    const q = questionFor(body.questionId, student);
    if (!validInt(selected, 0, q.options.length - 1)) fail(400, 'invalid_answer', '作答選項無效。');
    const key = `answer:${student.id}:${session}:${round}`;
    const at = stamp(body.recordedAt, true);
    const bonus = round === 3 ? bonusSource(body.bonus) : null;
    const readStored = () => db.prepare(`SELECT question_id, selected_index, round, source,
      bonus_kind, bonus_round, bonus_tile FROM recess_records WHERE event_key=?`).bind(key).first();
    function verifyStored(stored) {
      const originalBonus = storedBonus(stored);
      if (stored.question_id !== q.id || stored.selected_index !== selected ||
          (round === 3 && (!bonus || !originalBonus || bonus.kind !== originalBonus.kind ||
            bonus.round !== originalBonus.round || bonus.tile !== originalBonus.tile)))
        fail(409, 'answer_conflict', '這個回合已記錄其他答案或加碼來源，原紀錄已保留。');
    }
    if (round === 3) {
      const beforeAnswer = await summary(db, student.id);
      if (beforeAnswer.resetAt && at <= beforeAnswer.resetAt) return json({ ok: true, summary: beforeAnswer });
      const existing = await readStored();
      if (existing) {
        verifyStored(existing);
        return json({ ok: true, summary: await summary(db, student.id) });
      }
      if (!bonus) fail(400, 'invalid_bonus', '加碼題需要有效的機會或命運來源。');
      const plan = await bonusPlan(signingKey, student.id, session);
      if (!plan[bonus.kind][bonus.round - 1]) fail(403, 'bonus_not_eligible', '本次事件沒有抽到加碼題。');
      const { results: basics } = await db.prepare(`SELECT round, question_id FROM recess_records
        WHERE student_id=? AND session_id=? AND source='answer' AND round IN (1,2)`).bind(student.id, session).all();
      if (new Set(basics.map(item => item.round)).size !== 2) {
        const current = await summary(db, student.id);
        if (current.resetAt && at <= current.resetAt) return json({ ok: true, summary: current });
        fail(409, 'bonus_requires_base', '請先完成並同步本局的兩題基本題。');
      }
      if (basics.some(item => item.question_id === q.id))
        fail(400, 'bonus_question_repeated', '加碼題必須與本局兩題基本題不同。');
    }
    await db.batch(statements(db, { key, student, session, round: bonus ? null : round, bonus, q, selected,
      correct: Number(selected === q.correct_index), at, received, source: 'answer' }));
    const stored = await readStored();
    const current = await summary(db, student.id);
    if (current.resetAt && at <= current.resetAt) return json({ ok: true, summary: current });
    if (!stored) fail(409, 'bonus_requires_base', '本局基本題尚未完成同步，請稍後重試。');
    verifyStored(stored);
    return json({ ok: true, summary: current });
  }
  if (body && path === '/api/teacher/recess/import') {
    if (!Array.isArray(body.rows) || !validInt(body.rows.length, 1, 40)) fail(400, 'invalid_import', '每批可匯入 1 至 40 筆舊點數。');
    const batch = body.rows.flatMap(row => {
      if (!row || typeof row !== 'object' || (Object.hasOwn(row, 'points') && row.points !== 1))
        fail(400, 'invalid_import', '舊點數每筆必須為 1 點。');
      const student = studentFor(row.student_id), q = questionFor(row.question_id, student);
      return statements(db, { key: `legacy:${student.id}:${q.id}`, student, q, source: 'legacy',
        session: null, round: null, selected: null, correct: null, at: stamp(row.recorded_at, false), received });
    });
    const result = await db.batch(batch);
    return json({ ok: true, imported: result.filter((_, i) => i % 2 === 1).reduce((n, r) => n + Number(r.meta.changes), 0) });
  }
  if (body && path === '/api/teacher/recess/clear') {
    if (!Array.isArray(body.studentIds) || !body.studentIds.length || new Set(body.studentIds).size !== body.studentIds.length)
      fail(400, 'invalid_selection', '請選取要清除紀錄的學生。');
    const studentIds = body.studentIds.map(id => studentFor(id).id);
    await clearStudents(db, body.requestId, studentIds, received, fail);
    return json({ ok: true, studentsCleared: studentIds.length });
  }
  if (method === 'GET' && path === '/api/teacher/recess')
    return json({ ok: true, students: await students(db), updatedAt: received });
  if (method === 'GET' && path === '/api/teacher/recess/details') {
    const filters = [], args = [], search = url.searchParams;
    function where(condition, value) { filters.push(condition); args.push(value); }
    if (search.has('studentId')) where('r.student_id=?', studentFor(search.get('studentId')).id);
    let maxSeat = 40;
    if (search.has('classId')) {
      const classId = Number(search.get('classId'));
      maxSeat = classDetails(classId).seatMax;
      where('r.class_id=?', classId);
    }
    if (search.has('seat')) {
      const seat = Number(search.get('seat'));
      if (!validInt(seat, 1, maxSeat)) fail(400, 'invalid_student', '座號無效。');
      where('r.seat=?', seat);
    }
    if (search.has('before')) {
      const before = Number(search.get('before'));
      if (!validInt(before, 1, Number.MAX_SAFE_INTEGER)) fail(400, 'invalid_cursor', '紀錄頁碼無效。');
      where('r.id<?', before);
    }
    const sql = `SELECT r.id,r.student_id,r.class_id,r.seat,r.question_id,r.tile_name,r.recorded_at,r.received_at,
      r.round,r.session_id,r.source,r.correct,r.bonus_kind,r.bonus_round,r.bonus_tile,
      CASE WHEN p.record_id=r.id THEN 1 ELSE 0 END AS credited
      FROM recess_records r LEFT JOIN recess_points p ON p.student_id=r.student_id AND p.question_id=r.question_id
      ${filters.length ? 'WHERE ' + filters.join(' AND ') : ''} ORDER BY r.id DESC LIMIT 501`;
    const { results } = await db.prepare(sql).bind(...args).all();
    const rows = results.slice(0, 500).map(r => {
      const bonus = storedBonus(r);
      return { studentId: r.student_id, classId: r.class_id, seat: r.seat,
        questionId: r.question_id, tileName: r.tile_name, recordedAt: r.recorded_at, receivedAt: r.received_at,
        round: bonus ? 3 : r.round, isBonus: Boolean(bonus), bonus, sessionId: r.session_id,
        correct: r.correct === null ? null : r.correct === 1, credited: r.credited === 1, legacy: r.source === 'legacy' };
    });
    return json({ ok: true, rows, nextBefore: results.length > 500 ? results[499].id : null });
  }
  fail(404, 'not_found', '找不到這個紀錄服務。');
}
