const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const source = readFileSync(path.join(root, 'public/game/data.js'), 'utf8');
const bank = JSON.parse(JSON.stringify(vm.runInNewContext(`${source}\nBANK`, {}, { timeout: 1000 })));
const serverBank = JSON.parse(readFileSync(path.join(root, 'server/question-bank.json'), 'utf8'));
const byId = new Map(bank.map(question => [question.id, question]));

test('the rendered and server-scored question banks contain the same 243 questions', () => {
  assert.equal(bank.length, 243);
  assert.equal(byId.size, 243);
  assert.deepEqual(serverBank, bank, 'a stale server key must not score a revised client question');
  for (const level of ['L', 'M', 'H']) {
    const questions = bank.filter(question => question.level === level);
    assert.equal(questions.length, 81, level);
    const tiles = new Map();
    for (const question of questions) {
      assert.match(question.id, /^NA-\d{2}-[LMH][123]$/);
      assert.equal(question.id.slice(3, 5), question.tile_id);
      assert.equal(question.id[6], level);
      tiles.set(question.tile_id, (tiles.get(question.tile_id) || 0) + 1);
    }
    assert.equal(tiles.size, 27);
    assert.ok([...tiles.values()].every(count => count === 3));
  }
});

test('every question has a complete, valid answer mapping and explanation', () => {
  const counts = { L: 2, M: 3, H: 4 };
  for (const question of bank) {
    assert.equal(question.options.length, counts[question.level], question.id);
    assert.ok(question.options.every(option => typeof option === 'string' && option.trim()), question.id);
    assert.equal(new Set(question.options).size, question.options.length, `${question.id}: duplicate option text`);
    assert.ok(Number.isInteger(question.correct_index) && question.correct_index >= 0 && question.correct_index < question.options.length, question.id);
    assert.equal(question.correct_option, 'ABCD'[question.correct_index], question.id);
    assert.equal(question.correct_answer, question.options[question.correct_index], question.id);
    for (const field of ['passage', 'question', 'correct_answer', 'explanation']) {
      assert.ok(typeof question[field] === 'string' && question[field].trim(), `${question.id}: ${field}`);
    }
    assert.doesNotMatch(question.correct_answer + question.explanation, /待確認|需先修訂|現有選項沒有/, question.id);
    assert.equal(question.points, 1, question.id);
  }
});

test('all 81 low-grade questions render annotation matching the exact displayed text', () => {
  const textOf = tokens => tokens.map(token => token.text).join('');
  let checkedGroups = 0;
  for (const question of bank.filter(item => item.level === 'L')) {
    for (const field of ['tile_name', 'passage', 'question', 'explanation', 'correct_answer']) {
      const tokens = question.zhuyin[field];
      assert.ok(Array.isArray(tokens) && tokens.length, `${question.id}: ${field}`);
      assert.equal(textOf(tokens), question[field], `${question.id}: ${field}`);
      for (const token of tokens) {
        assert.equal(typeof token.text, 'string');
        assert.equal(typeof token.zhuyin, 'string');
        assert.match(token.zhuyin, /^[\u3100-\u312f˙ˊˇˋ ]*$/);
      }
      checkedGroups++;
    }
    assert.equal(question.zhuyin.options.length, 2, question.id);
    question.zhuyin.options.forEach((tokens, index) => {
      assert.equal(textOf(tokens), question.options[index], `${question.id}: option ${index}`);
      checkedGroups++;
    });
  }
  assert.equal(checkedGroups, 567);
});

test('approved revisions replace old ambiguous options and answer keys', () => {
  const cases = [
    ['NA-06-L2', 1, '種子'],
    ['NA-31-L2', 1, '冰河'],
    ['NA-15-M2', 0, '美國和歐洲'],
    ['NA-26-M3', 2, '可以，如今可自由配色'],
    ['NA-31-M2', 2, '戰艦'],
    ['NA-15-H3', 2, '踢踏舞步'],
    ['NA-23-H1', 3, '綠野仙蹤：電腦長片'],
    ['NA-30-H2', 0, '兩種球類運動都是美國人發明的'],
    ['NA-31-H2', 3, '南極航道'],
  ];
  for (const [id, index, answer] of cases) {
    assert.equal(byId.get(id).correct_index, index, id);
    assert.equal(byId.get(id).correct_answer, answer, id);
  }
  assert.deepEqual(byId.get('NA-06-L2').options, ['葉子', '種子']);
  assert.match(byId.get('NA-15-M2').question, /哪組地區/);
  assert.equal(byId.get('NA-31-M2').question, '哪一項沒有被閱讀資訊直接列出？');
  assert.equal(byId.get('NA-15-H3').question, '下列何者不是文中列舉的嘻哈文化元素？');
  assert.equal(byId.get('NA-31-H2').question, '下列哪一項不符合文中提到的格陵蘭優勢？');
  assert.match(byId.get('NA-30-H2').passage, /壘球起源於美國芝加哥/);
  assert.equal(byId.get('NA-23-H1').options[2], '威利汽船：黑白有聲動畫');
});
