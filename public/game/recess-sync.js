/* Recess only. Each student/session/round has its own durable outbox key.
 * Sessions, tickets and aggregate totals are held in memory, never in the ledger. */
(function (root) {
  'use strict';
  if (root.NARecessSync) return;

  const PREFIX = 'NA_Knowledge_2026_recess_answer_v1:';
  const HISTORY = 'NA_Knowledge_2026_recess_import_v1';
  const OFFLINE = '尚未連上伺服器，恢復連線後會再試。';
  const NO_TOTAL = '暫時無法取得雲端點數，請先參考本機紀錄。';
  const UNSAVED = '待傳作答未能寫入本機，請保留此頁，連線後重試。';
  const INVALID = '部分待傳資料無法讀取，已保留原始資料，請老師協助。';
  const queue = new Map(), completed = new Set(), listeners = new Set();
  const sessions = new Map(), bonusPlans = new Map(), totals = new Map();
  let active = null, registration = null, timer = null, delay = 5000;
  let damaged = 0, readError = '', migration = null, migrationError = '';
  let status;

  function publish(syncing, imported, error) {
    const pending = queue.size + damaged;
    const volatile = Array.from(queue.values()).some(entry => !entry.saved);
    const problem = volatile ? UNSAVED : readError || (damaged ? INVALID : '') || error || migrationError;
    status = Object.freeze({ ok: !problem && !pending, pending, imported, syncing,
      ...(problem ? { error: problem } : {}) });
    for (const listener of listeners) {
      try { listener(status); } catch (_) {} // UI failures must never block play.
    }
    return status;
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    try { listener(status); } catch (_) {}
    return () => listeners.delete(listener);
  }

  function uuid() {
    if (typeof root.crypto.randomUUID === 'function') return root.crypto.randomUUID();
    const bytes = root.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
  }

  const validId = id => typeof id === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(id);
  const validTime = s => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(s) && Number.isFinite(Date.parse(s));

  function band(student) {
    if (typeof student !== 'string' || !/^[1-9]\d{4}$/.test(student)) return null;
    const grade = Number(student[0]), group = Number(student.slice(1, 3)), seat = Number(student.slice(3));
    if (group < 1 || group > (grade <= 6 ? 3 : 10) || seat < 1 || seat > (grade < 6 ? 30 : grade === 6 ? 33 : 40)) return null;
    return grade <= 2 ? 'L' : grade <= 6 ? 'M' : 'H';
  }

  function validPair(student, question) {
    if (typeof question !== 'string') return false;
    const match = /^NA-(\d\d)-([LMH])[123]$/.exec(question);
    if (!match || match[2] !== band(student)) return false;
    const tile = Number(match[1]);
    return tile >= 1 && tile <= 31 && ![5, 13, 21, 29].includes(tile);
  }

  function answer(input, requestId) {
    const { studentId, sessionId, round, questionId, selectedIndex, recordedAt } = input;
    if (!validPair(studentId, questionId) || !validId(sessionId) || !validId(requestId)
      || ![1, 2, 3].includes(round) || !validTime(recordedAt) || !Number.isInteger(selectedIndex)
      || selectedIndex < 0 || selectedIndex >= ({ L: 2, M: 3, H: 4 })[band(studentId)]) throw Error();
    let bonus;
    if (round === 3) {
      const source = input.bonus;
      if (!source || ![1, 2].includes(source.round)
        || !(source.kind === 'chance' && [5, 21].includes(source.tile)
          || source.kind === 'fate' && [13, 29].includes(source.tile))) throw Error();
      bonus = { kind: source.kind, round: source.round, tile: source.tile };
    } else if (input.bonus != null) throw Error();
    return { requestId, studentId, sessionId, round, questionId, selectedIndex, recordedAt,
      ...(bonus ? { bonus } : {}) };
  }

  const keyOf = item => PREFIX + item.studentId + ':' + item.sessionId + ':' + item.round;

  function persist(key, entry) {
    try {
      const stored = root.localStorage.getItem(key);
      if (stored === null) root.localStorage.setItem(key, JSON.stringify(entry.item));
      else {
        // Another tab may already own this answer. Never replace it on a retry.
        const value = JSON.parse(stored);
        const existing = answer(value, value.requestId);
        if (keyOf(existing) !== key) return;
        entry.item = existing;
      }
      entry.saved = true;
    } catch (_) {} // Keep the in-memory copy and flag it until acknowledged.
  }

  function readOutbox() {
    readError = '';
    damaged = 0;
    try {
      const storage = root.localStorage;
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key?.startsWith(PREFIX) || queue.has(key)) continue;
        const raw = storage.getItem(key);
        if (raw === null) continue;
        try {
          const value = JSON.parse(raw);
          const item = answer(value, value.requestId);
          if (keyOf(item) !== key) throw Error();
          queue.set(key, { item, saved: true });
        } catch (_) { damaged++; }
      }
      for (const [key, entry] of queue) if (!entry.saved) persist(key, entry);
    } catch (_) { readError = '無法讀取本機待傳作答，請確認瀏覽器儲存權限。'; }
  }

  // Freeze the old append-only ledger boundary before any new points are earned.
  // The only migration metadata stored is a limit and the next unread row.
  function readMigration() {
    if (!root.NAFlashPoints) return;
    try {
      const raw = root.localStorage.getItem(HISTORY);
      if (raw === null) {
        if (!migration) {
          const ledger = root.NAFlashPoints.read();
          if (!ledger.ok) throw Error();
          migration = { limit: ledger.rows.length, next: 0 };
        }
        root.localStorage.setItem(HISTORY, JSON.stringify(migration));
      } else {
        const value = JSON.parse(raw);
        if (!Number.isSafeInteger(value.limit) || !Number.isSafeInteger(value.next)
          || value.next < 0 || value.next > value.limit) throw Error();
        migration = value;
      }
      migrationError = '';
    } catch (_) { migrationError = '無法確認舊點數的匯入進度，請保留本機資料。'; }
  }

  async function request(path, body) {
    const controller = new AbortController();
    const timeout = root.setTimeout(() => controller.abort(), 12000);
    try {
      const response = await root.fetch(path, {
        method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
        redirect: 'error', signal: controller.signal,
        headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      if (!response.ok) throw Object.assign(Error(), { status: response.status });
      const result = await response.json();
      if (result?.ok !== true) throw Error();
      return result;
    } finally { root.clearTimeout(timeout); }
  }

  function summary(studentId) { return totals.get(studentId)?.display ?? null; }

  function rememberTotal(studentId, value) {
    if (value?.studentId !== studentId || !Number.isSafeInteger(value.total) || value.total < 0) return;
    const previous = totals.get(studentId);
    const version = value.resetVersion ?? 0;
    if (!Number.isSafeInteger(version) || version < (previous?.version ?? 0)) return;
    const total = previous?.version === version ? Math.max(previous.display.total, value.total) : value.total;
    totals.set(studentId, { version, display: Object.freeze({ studentId, total }) });
  }

  function forgetSession(scope) {
    sessions.delete(scope);
    bonusPlans.delete(scope);
  }

  function rememberPlan(scope, value) {
    const valid = value && ['chance', 'fate'].every(kind => Array.isArray(value[kind])
      && value[kind].length === 2 && value[kind].every(allowed => typeof allowed === 'boolean'));
    if (!valid) { bonusPlans.delete(scope); return; }
    bonusPlans.set(scope, Object.freeze({
      chance: Object.freeze([...value.chance]), fate: Object.freeze([...value.fate])
    }));
  }

  // This is deliberately synchronous. An unavailable plan never holds up a roll
  // and an older server can continue serving the ordinary two-question game.
  function bonusEligible(studentId, sessionId, round, kind) {
    if (!band(studentId) || !validId(sessionId) || ![1, 2].includes(round)
      || !['chance', 'fate'].includes(kind) || root.navigator?.onLine === false) return false;
    return bonusPlans.get(studentId + ':' + sessionId)?.[kind][round - 1] === true;
  }

  function ticketFor(studentId, sessionId) {
    const scope = studentId + ':' + sessionId;
    if (!sessions.has(scope)) {
      const pending = request('/api/recess/session', { requestId: uuid(), studentId, sessionId }).then(result => {
        if (typeof result.ticket !== 'string' || !result.ticket) throw Error();
        rememberTotal(studentId, result.summary);
        if (sessions.get(scope) === pending) rememberPlan(scope, result.bonusPlan);
        return result.ticket;
      }).catch(error => {
        if (sessions.get(scope) === pending) forgetSession(scope);
        throw error;
      });
      sessions.set(scope, pending);
      if (sessions.size > 4) {
        const current = registration && registration.studentId + ':' + registration.sessionId;
        const oldest = Array.from(sessions.keys()).find(key => key !== current);
        if (oldest) forgetSession(oldest);
      }
    }
    return sessions.get(scope);
  }

  async function prepare(studentId, sessionId) {
    if (!band(studentId) || !validId(sessionId)) return null;
    const current = { studentId, sessionId, retry: false };
    registration = current;
    try {
      if (root.navigator?.onLine === false) throw Error();
      await ticketFor(studentId, sessionId);
      if (current === registration) publish(status.syncing, status.imported);
      return summary(studentId);
    } catch (_) {
      current.retry = true;
      if (current === registration) publish(status.syncing, status.imported, NO_TOTAL);
      return null;
    }
  }

  async function backfill(state) {
    if (migrationError || !migration || migration.next >= migration.limit) return;
    const access = await request('/api/recess/status');
    if (access.canImport === false) return;
    if (access.canImport !== true) throw Error();
    const ledger = root.NAFlashPoints.read();
    if (!ledger.ok || ledger.rows.length < migration.limit) throw Error();
    const seen = new Set();
    for (let i = 0; i < migration.limit && !queue.size;) {
      const rows = [];
      while (i < migration.limit && rows.length < 40) {
        const index = i++;
        const { student_id, question_id, recorded_at } = ledger.rows[index];
        const key = student_id + ':' + question_id;
        if (!validPair(student_id, question_id) || seen.has(key)) continue;
        seen.add(key);
        if (index < migration.next) continue;
        rows.push({ student_id, question_id, ...(validTime(recorded_at) ? { recorded_at } : {}) });
      }
      if (rows.length) {
        const result = await request('/api/teacher/recess/import', { requestId: uuid(), rows });
        if (!Number.isInteger(result.imported) || result.imported < 0 || result.imported > rows.length) throw Error();
        state.imported += result.imported;
      }
      const next = { limit: migration.limit, next: i };
      root.localStorage.setItem(HISTORY, JSON.stringify(next));
      migration = next;
    }
  }

  async function drain() {
    readOutbox();
    readMigration();
    const state = { imported: 0 };
    let error = '';
    publish(true, 0);
    if (root.navigator?.onLine === false) {
      return publish(false, 0, queue.size || migration?.next < migration?.limit ? OFFLINE : registration?.retry ? NO_TOTAL : '');
    }
    do {
      const attempted = new Set();
      function nextEntry() {
        let next = null;
        for (const pair of queue) {
          const [key, entry] = pair, item = entry.item;
          if (attempted.has(key)) continue;
          // A rejected or pending base answer keeps its own bonus waiting, while
          // other students may still sync. Storage insertion order is irrelevant.
          if (item.round === 3 && [1, 2].some(round => queue.has(keyOf({ ...item, round })))) continue;
          if (!next || item.round < next[1].item.round) next = pair;
        }
        return next;
      }
      let next;
      while ((next = nextEntry())) {
        const [key, entry] = next;
        const { studentId, sessionId } = entry.item;
        try {
          const ticket = await ticketFor(studentId, sessionId);
          // Recording can add either base answer while its ticket is loading.
          // Re-select immediately before POST so a bonus never jumps that queue.
          if (nextEntry()?.[0] !== key) continue;
          attempted.add(key);
          const result = await request('/api/recess/answer', { ...entry.item, ticket });
          rememberTotal(studentId, result.summary);
          if (entry.saved) root.localStorage.removeItem(key);
          queue.delete(key);
          completed.add(key);
          if (completed.size > 256) completed.delete(completed.values().next().value);
        } catch (failure) {
          attempted.add(key);
          if (failure?.status === 401) {
            forgetSession(studentId + ':' + sessionId);
            return publish(false, state.imported, '同步憑證已失效，將重新連線後再試。');
          }
          if (failure?.status === 403) return publish(false, state.imported, '無法取得同步權限，請老師協助。');
          if (![400, 409, 422].includes(failure?.status)) return publish(false, state.imported, OFFLINE);
          error = '部分作答尚未獲得伺服器確認，已保留待傳資料。';
        }
      }
      if (error) break;
      try { await backfill(state); }
      catch (_) { error = '舊點數尚未完成匯入，原始紀錄仍保留在本機。'; }
      // The retry button must also recover a failed registration before play.
      if (!error && registration && (registration.retry || state.imported)) {
        const current = registration;
        if (state.imported) forgetSession(current.studentId + ':' + current.sessionId);
        try {
          await ticketFor(current.studentId, current.sessionId);
          current.retry = false;
        } catch (_) {
          current.retry = true;
          error = NO_TOTAL;
        }
      }
    } while (queue.size && !error);
    return publish(false, state.imported, error);
  }

  function flush() {
    if (active) return active;
    if (timer !== null) root.clearTimeout(timer);
    timer = null;
    active = Promise.resolve().then(drain).catch(() => publish(false, 0, OFFLINE)).finally(() => {
      active = null;
      if (status.ok) delay = 5000;
      else if (root.navigator?.onLine !== false && root.setTimeout && (queue.size || registration?.retry || migration?.next < migration?.limit)) {
        timer = root.setTimeout(flush, delay);
        delay = Math.min(delay * 2, 120000);
      }
    });
    return active;
  }

  function record(input) {
    try {
      const item = answer(input, uuid());
      const key = keyOf(item);
      if (completed.has(key) || queue.has(key)) return status;
      const entry = { item, saved: false };
      queue.set(key, entry);
      persist(key, entry);
      publish(true, 0);
      void flush();
    } catch (_) { publish(false, 0, '此筆作答未能加入待傳清單，請老師協助。'); }
    return status;
  }

  root.NARecessSync = Object.freeze({ record, flush, subscribe, summary, prepare, bonusEligible });
  readMigration();
  readOutbox();
  publish(false, 0);
  root.addEventListener?.('online', flush);
  root.addEventListener?.('pageshow', event => { if (event.persisted) void flush(); });
  if (queue.size || (migration && migration.next < migration.limit)) void flush();
})(globalThis);
