/* 北美知識大亨 — recess points in this browser only.
 * This ledger is independent of classroom coins and per-session counters.
 * Keep the original key and rows; never replace unreadable data with [].
 */
(function (root) {
  'use strict';

  const STORAGE_KEY = 'NA_Knowledge_2026_points_v1';
  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const isId = value => typeof value === 'string' && value.length > 0 && value.trim() === value;
  const isPositiveInteger = value => Number.isSafeInteger(value) && value > 0;

  function storageFor(storage) {
    try {
      const value = storage === undefined ? root.localStorage : storage;
      if (!value || typeof value.getItem !== 'function') return null;
      return value;
    } catch (_) {
      return null;
    }
  }

  function read(storage) {
    const target = storageFor(storage);
    if (!target) return { ok: false, rows: null, error: 'storage_unavailable' };
    let raw;
    try { raw = target.getItem(STORAGE_KEY); }
    catch (_) { return { ok: false, rows: null, error: 'storage_read_failed' }; }
    if (raw === null) return { ok: true, rows: [] };
    let rows;
    try { rows = JSON.parse(raw); }
    catch (_) { return { ok: false, rows: null, error: 'invalid_ledger' }; }
    // Metadata from older versions is retained verbatim. The fields needed for
    // counting and duplicate protection must still describe one earned point.
    if (!Array.isArray(rows) || rows.some(row => !isRecord(row)
      || !isId(row.student_id) || !isId(row.question_id) || row.points !== 1)) {
      return { ok: false, rows: null, error: 'invalid_ledger' };
    }
    return { ok: true, rows };
  }

  function summarizeRows(studentId, rows) {
    const questionIds = [...new Set(rows
      .filter(row => row.student_id === studentId)
      .map(row => row.question_id))];
    // Preserve any historical duplicate rows, but a question is worth at most
    // one point for this student, including when displaying the total.
    return { ok: true, total: questionIds.length, questionIds };
  }

  function summary(studentId, storage) {
    if (!isId(studentId)) return { ok: false, total: null, questionIds: [], error: 'invalid_student_id' };
    const loaded = read(storage);
    if (!loaded.ok) return { ok: false, total: null, questionIds: [], error: loaded.error };
    return summarizeRows(studentId, loaded.rows);
  }

  function award(student, questionId, storage, now) {
    if (!isRecord(student) || !isId(student.id)
      || !isPositiveInteger(student.grade) || !isPositiveInteger(student.classId)
      || !isPositiveInteger(student.seat)) {
      return { status: 'failed', total: null, error: 'invalid_student' };
    }
    if (!isId(questionId)) return { status: 'failed', total: null, error: 'invalid_question_id' };
    const target = storageFor(storage);
    if (!target) return { status: 'failed', total: null, error: 'storage_unavailable' };
    const loaded = read(target);
    if (!loaded.ok) return { status: 'failed', total: null, error: loaded.error };
    const current = summarizeRows(student.id, loaded.rows);
    if (current.questionIds.includes(questionId)) return { status: 'duplicate', total: current.total };
    let recordedAt;
    try { recordedAt = new Date(now === undefined ? Date.now() : now).toISOString(); }
    catch (_) { return { status: 'failed', total: null, error: 'invalid_time' }; }
    const next = loaded.rows.concat({
      student_id: student.id,
      grade: student.grade,
      class_id: student.classId,
      seat: student.seat,
      question_id: questionId,
      points: 1,
      recorded_at: recordedAt
    });
    try { target.setItem(STORAGE_KEY, JSON.stringify(next)); }
    catch (_) { return { status: 'failed', total: null, error: 'storage_write_failed' }; }
    return { status: 'saved', total: current.total + 1 };
  }

  const api = Object.freeze({ STORAGE_KEY, read, summary, award });
  root.NAFlashPoints = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
