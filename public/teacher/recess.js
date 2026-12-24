(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const api = '/api/teacher/recess';
  const time = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric',
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  const format = value => value ? time.format(new Date(value)) : '未記錄';
  const seat = n => String(n).padStart(2, '0');
  const outcome = r => r.legacy ? '舊點數' : !r.correct ? '答錯' : r.credited ? '答對' : '答對（已集點）';
  const bonus = r => !r.legacy && r.isBonus === true && r.round === 3
    && [1, 2].includes(r.bonus?.round)
    && (r.bonus.kind === 'chance' && [5, 21].includes(r.bonus.tile)
      || r.bonus.kind === 'fate' && [13, 29].includes(r.bonus.tile));
  const fields = r => [format(r.recordedAt), r.legacy ? '—' : bonus(r) ? '加碼題' : r.round ?? '—',
    r.questionId, r.tileName, outcome(r), Number(r.credited)];
  const filterControls = ['recessClass', 'recessSeat', 'recessClear', 'recessRefresh'];
  const selected = new Set();
  let request, allowed, generation = 0, students = [], detailId = '', nextBefore = null, exporting = false;
  let deleting = false, deleteBody = null;

  function element(tag, value) {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = String(value);
    return node;
  }
  function message(text, warning = false) {
    $('recessStatus').textContent = text;
    $('recessStatus').dataset.warning = String(warning);
  }
  function close() {
    generation++;
    students = []; detailId = ''; nextBefore = null; exporting = false;
    selected.clear(); deleting = false; deleteBody = null;
    if ($('recessDialog').open) $('recessDialog').close();
    for (const id of ['recessStats', 'recessStudents', 'recessRows', 'recessDetailTitle', 'recessDetailStatus']) $(id).replaceChildren();
    $('recessPanel').hidden = $('recessReport').hidden = true;
    $('recessCsv').textContent = '匯出篩選明細 CSV';
    for (const id of [...filterControls, 'recessCsv']) $(id).disabled = false;
    $('recessDelete').disabled = true;
    message('');
  }
  function errorText(error) {
    if (error.status === 403) return '這個帳號沒有查看下課紀錄的權限，請使用指定教師帳號登入。';
    if (error.code === 'teacher_configuration') return '下課紀錄尚未設定管理教師，暫時無法查看。';
    return error.message || '暫時無法取得紀錄，請稍後重試。';
  }
  function failed(error, id) {
    if (id !== generation) return;
    close();
    if (error.status !== 401) {
      $('recessPanel').hidden = false;
      message(errorText(error), true);
    }
  }
  function row(values) {
    const tr = element('tr');
    for (const value of values) tr.append(element('td', value));
    return tr;
  }
  function filters() {
    const params = new URLSearchParams();
    if ($('recessClass').value) params.set('classId', $('recessClass').value);
    if ($('recessSeat').value) params.set('seat', $('recessSeat').value);
    return params;
  }
  function updateDelete() {
    $('recessDelete').disabled = deleting || exporting || !selected.size;
  }
  function render() {
    const filter = filters();
    const list = students.filter(s => (!filter.has('classId') || Number(filter.get('classId')) === s.classId)
      && (!filter.has('seat') || Number(filter.get('seat')) === s.seat));
    $('recessStudents').replaceChildren();
    for (const s of list) {
      const tr = row(['', s.classId, seat(s.seat), s.points, s.legacyPoints, s.plays, s.attempts,
        s.correct, s.attempts - s.correct, format(s.lastAt)]);
      const check = element('input');
      check.type = 'checkbox';
      check.checked = selected.has(s.studentId);
      check.disabled = deleting || exporting;
      check.setAttribute('aria-label', `選取 ${s.classId} 班 ${seat(s.seat)} 號`);
      check.onchange = () => {
        if (check.checked) selected.add(s.studentId);
        else selected.delete(s.studentId);
        deleteBody = null;
        updateDelete();
      };
      tr.children[0].append(check);
      const button = element('button', '查看明細');
      button.className = 'button button-small button-light';
      button.type = 'button';
      button.setAttribute('aria-label', `查看 ${s.classId} 班 ${s.seat} 號明細`);
      button.onclick = () => details(s);
      const cell = element('td');
      cell.append(button); tr.append(cell); $('recessStudents').append(tr);
    }
    const sum = key => list.reduce((n, s) => n + s[key], 0);
    $('recessStats').replaceChildren();
    for (const [label, value] of [['參與人數', list.length], ['累積點數', sum('points')], ['遊玩局數', sum('plays')], ['作答題數', sum('attempts')]]) {
      const item = element('div', label);
      item.append(element('strong', value)); $('recessStats').append(item);
    }
    $('recessEmpty').hidden = list.length > 0;
    $('recessEmpty').textContent = students.length ? '沒有符合篩選條件的學生。' : '目前還沒有已同步的下課紀錄。';
    $('recessCsv').disabled = deleting || exporting || !list.length;
    updateDelete();
  }
  function options(id, label, numbers) {
    const node = $(id), saved = node.value;
    node.replaceChildren();
    for (const n of ['', ...numbers]) {
      const option = element('option', n === '' ? label : n);
      option.value = String(n);
      node.append(option);
    }
    node.value = numbers.includes(Number(saved)) ? saved : '';
  }
  function setSeats() {
    const classId = Number($('recessClass').value);
    const grade = Math.floor(classId / 100);
    const maximum = grade === 6 ? 33 : grade >= 1 && grade <= 5 ? 30 : 40;
    options('recessSeat', '全部座號', Array.from({ length: maximum }, (_, i) => i + 1));
  }
  function changeFilter() {
    selected.clear(); deleteBody = null;
    render();
  }
  async function open(fetchData, permission) {
    close();
    request = fetchData; allowed = permission;
    const id = generation;
    $('recessPanel').hidden = false;
    if (permission === false) { message(errorText({ status: 403 }), true); return; }
    $('recessRefresh').disabled = true;
    message('正在同步這台裝置並載入下課紀錄…');
    try {
      const sync = await window.NARecessSync?.flush();
      if (id !== generation) return;
      const result = await request(api);
      if (id !== generation) return;
      if (!Array.isArray(result.students)) throw Error('紀錄格式無法辨識，請重新整理。');
      students = result.students;
      options('recessClass', '全部班級', [...new Set(students.map(s => s.classId))].sort((a,b) => a-b));
      setSeats();
      render();
      $('recessReport').hidden = false;
      const warning = !sync?.ok;
      const text = warning ? sync?.error || '本機可能還有待同步的紀錄。' : sync.imported ? `已補入 ${sync.imported} 筆舊點數。` : '';
      message(text + ' 資料更新於 ' + format(result.updatedAt), warning);
    } catch (error) { failed(error, id); }
    finally { if (id === generation) $('recessRefresh').disabled = false; }
  }
  async function page(params, before) {
    if (before !== null) params.set('before', before);
    const result = await request(api + '/details?' + params.toString());
    if (!Array.isArray(result.rows) || (result.nextBefore !== null &&
      (!Number.isSafeInteger(result.nextBefore) || result.nextBefore < 1 || (before && result.nextBefore >= before))))
      throw Error('明細資料不完整，請重新載入。');
    return result;
  }
  async function details(student) {
    if (student) {
      detailId = student.studentId; nextBefore = null;
      $('recessDetailTitle').textContent = `${student.classId} 班 ${seat(student.seat)} 號・累積 ${student.points} 點`;
      $('recessRows').replaceChildren();
      $('recessDialog').showModal();
    }
    const id = generation, target = detailId;
    $('recessMore').hidden = true;
    $('recessDetailStatus').textContent = '正在載入明細…';
    try {
      const result = await page(new URLSearchParams({ studentId: target }), nextBefore);
      if (id !== generation || target !== detailId || !$('recessDialog').open) return;
      for (const r of result.rows) $('recessRows').append(row(fields(r)));
      nextBefore = result.nextBefore;
      $('recessMore').hidden = nextBefore === null;
      $('recessDetailStatus').textContent = `依同步順序顯示 ${$('recessRows').children.length} 筆，最新在前。`;
    } catch (error) { failed(error, id); }
  }
  function csvCell(value) {
    let text = String(value ?? '');
    if (/^\s*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }
  async function clearRecords() {
    if (deleting || exporting || !selected.size) return;
    const targets = students.filter(s => selected.has(s.studentId));
    const names = targets.slice(0, 5).map(s => `${s.classId} 班 ${seat(s.seat)} 號`).join('、');
    const remaining = targets.length > 5 ? `等 ${targets.length} 位學生` : '';
    if (!window.confirm(`確定清除 ${names}${remaining}的所有下課紀錄，並將累積點數歸零？清除後無法復原。`)) return;

    const id = generation;
    deleteBody ??= { requestId: crypto.randomUUID(), studentIds: targets.map(s => s.studentId) };
    deleting = true;
    for (const name of filterControls) $(name).disabled = true;
    render();
    message('正在清除所選紀錄…');
    try {
      const result = await request(api + '/clear', { body: deleteBody });
      if (id !== generation) return;
      if (result.studentsCleared !== targets.length) throw Error('尚未確認清除結果，請稍後重試。');
      students = students.filter(s => !selected.has(s.studentId));
      selected.clear(); deleteBody = null;
      message(`已清除 ${result.studentsCleared} 位學生的下課紀錄，累積點數已歸零。`);
    } catch (error) {
      if (id === generation) message(errorText(error), true);
    } finally {
      if (id === generation) {
        deleting = false;
        for (const name of filterControls) $(name).disabled = false;
        render();
      }
    }
  }
  async function download() {
    if (exporting || deleting) return;
    const id = generation, params = filters();
    exporting = true;
    for (const name of filterControls) $(name).disabled = true;
    render();
    $('recessCsv').textContent = '正在匯出…';
    try {
      const rows = [['班級','座號','紀錄時間（臺灣）','回合','題號','主題','結果','獲得點數']];
      let before = null;
      do {
        const result = await page(params, before);
        if (id !== generation) return;
        for (const r of result.rows) rows.push([r.classId, seat(r.seat), ...fields(r)]);
        before = result.nextBefore;
      } while (before !== null);
      const text = rows.map(values => values.map(csvCell).join(',')).join('\r\n');
      const url = URL.createObjectURL(new Blob(['\uFEFF', text], { type: 'text/csv;charset=utf-8' }));
      const link = element('a');
      link.href = url; link.download = '下課集點明細.csv';
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { failed(error, id); }
    finally {
      if (id === generation) {
        exporting = false;
        for (const name of filterControls) $(name).disabled = false;
        render();
        $('recessCsv').textContent = '匯出篩選明細 CSV';
      }
    }
  }
  $('recessRefresh').onclick = () => open(request, allowed);
  $('recessClass').onchange = () => { setSeats(); changeFilter(); };
  $('recessSeat').onchange = changeFilter;
  $('recessClear').onclick = () => { $('recessClass').value = ''; $('recessSeat').value = ''; setSeats(); changeFilter(); };
  $('recessDelete').onclick = clearRecords;
  $('recessMore').onclick = () => details();
  $('recessCsv').onclick = download;
  window.NARecessPanel = Object.freeze({ open, close });
})();
