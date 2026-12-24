const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const bank = JSON.parse(fs.readFileSync(path.join(root, 'server/question-bank.json'), 'utf8'));
const data = JSON.parse(fs.readFileSync(path.join(root, 'server/character-hints.json'), 'utf8'));
const evidence = id => data.hints[id].evidence.join(' ');

test('Anne has curated evidence for all 243 current questions and all three levels', () => {
  assert.equal(data.version, 1);
  assert.equal(bank.length, 243);
  assert.deepEqual(Object.keys(data.hints).sort(), bank.map(q => q.id).sort());
  for (const level of ['L', 'M', 'H']) {
    assert.equal(bank.filter(q => q.level === level && data.hints[q.id]).length, 81);
  }
});

test('every hint matches the exact source passage and contains only one or two ordered original spans', () => {
  for (const q of bank) {
    const hint = data.hints[q.id];
    assert.deepEqual(Object.keys(hint).sort(), ['correct_index', 'evidence', 'options', 'passage', 'question'], q.id);
    assert.equal(hint.passage, q.passage, q.id + ' must be reviewed again when its passage changes');
    assert.equal(hint.question, q.question, q.id + ' must match the exact prompt, not just a shared passage');
    assert.deepEqual(hint.options, q.options, q.id + ' must match the original options and their order');
    assert.equal(hint.correct_index, q.correct_index, q.id + ' must match the reviewed scoring relationship');
    assert.ok(Array.isArray(hint.evidence) && hint.evidence.length >= 1 && hint.evidence.length <= 2, q.id);
    let previousEnd = 0;
    for (const span of hint.evidence) {
      assert.equal(typeof span, 'string', q.id);
      assert.ok(span.trim().length >= 2, q.id);
      const start = q.passage.indexOf(span);
      assert.ok(start >= 0, q.id + ' must use original text, never an invented explanation');
      assert.equal(q.passage.indexOf(span, start + 1), -1, q.id + ' must identify one unambiguous span');
      assert.ok(start >= previousEnd, q.id + ' spans must not overlap or reverse reading order');
      previousEnd = start + span.length;
    }
  }
});

test('comparison and calculation questions retain both required pieces of evidence', () => {
  assert.match(evidence('NA-01-L2'), /276.*272/);
  assert.match(evidence('NA-01-H3'), /美國.*983.*3億.*加拿大.*998.*4000萬/);
  assert.match(evidence('NA-10-H3'), /1886.*1984/);
  assert.match(evidence('NA-14-H1'), /1021.*1492/);
  assert.match(evidence('NA-28-M3'), /10至12.*9至12/);
  assert.match(evidence('NA-30-M3'), /1891.*1895/);
});

test('questions whose passages differ from neighbouring IDs use their own revised source', () => {
  assert.match(evidence('NA-14-L2'), /外面覆蓋草皮/);
  assert.match(evidence('NA-17-H2'), /火山區.*地下熱能.*間歇泉/);
  assert.doesNotMatch(evidence('NA-17-H2'), /班夫|賈斯珀/);
  assert.match(evidence('NA-17-H3'), /觀察冰河.*全球暖化/);
  assert.match(evidence('NA-18-H2'), /挖出能夠儲水的坑洞/);
  assert.match(evidence('NA-18-H3'), /保育工作逐漸恢復族群數量/);
  assert.match(evidence('NA-20-H2'), /加拿大的國家象徵/);
  assert.match(evidence('NA-27-H2'), /加州.*16歲.*駕駛訓練及考試/);
  assert.match(evidence('NA-31-H3'), /丹麥王國內的自治地區.*並未成為美國領土/);
});

test('negative questions expose relevant source evidence rather than their answer option', () => {
  assert.match(evidence('NA-25-H2'), /先笑出聲或跟不上節奏的人就輸了/);
  assert.doesNotMatch(evidence('NA-25-H2'), /只要不笑就贏了/);
  assert.match(evidence('NA-30-H2'), /加拿大體育教師奈史密斯/);
  assert.match(evidence('NA-30-H3'), /每年.*世界少棒錦標賽/);
  assert.match(evidence('NA-31-H2'), /北極航道/);
  assert.doesNotMatch(evidence('NA-31-H2'), /南極航道/);
});
