/* Student controls use a small, explicit phrase dictionary. Never infer a
 * polyphonic character's reading from an unrelated question in BANK.
 * Checked against 教育部《國語辭典簡編本》:
 * 擲骰子 https://dict.concised.moe.edu.tw/dictView.jsp?ID=29118
 * 角色   https://dict.concised.moe.edu.tw/dictView.jsp?ID=24116
 * 更換   https://dict.concised.moe.edu.tw/dictView.jsp?ID=16566
 * 重新   https://dict.concised.moe.edu.tw/dictView.jsp?ID=33086
 * 妮     https://dict.concised.moe.edu.tw/dictView.jsp?ID=12566
 */
(function (root) {
  'use strict';

  const phraseReadings = [
    ['北美知識大亨', 'ㄅㄟˇ ㄇㄟˇ ㄓ ㄕˋ ㄉㄚˋ ㄏㄥ'],
    ['湯姆', 'ㄊㄤ ㄇㄨˇ'],
    ['哈克', 'ㄏㄚ ㄎㄜˋ'],
    ['蘇洛', 'ㄙㄨ ㄌㄨㄛˋ'],
    ['桃樂絲', 'ㄊㄠˊ ㄌㄜˋ ㄙ'],
    ['安妮', 'ㄢ ㄋㄧˊ'],
    ['喬', 'ㄑㄧㄠˊ'],
    ['擲骰子', 'ㄓˊ ㄊㄡˊ ˙ㄗ'],
    ['請先報到', 'ㄑㄧㄥˇ ㄒㄧㄢ ㄅㄠˋ ㄉㄠˋ'],
    ['尚未報到', 'ㄕㄤˋ ㄨㄟˋ ㄅㄠˋ ㄉㄠˋ'],
    ['集點冒險', 'ㄐㄧˊ ㄉㄧㄢˇ ㄇㄠˋ ㄒㄧㄢˇ'],
    ['下課快閃', 'ㄒㄧㄚˋ ㄎㄜˋ ㄎㄨㄞˋ ㄕㄢˇ'],
    ['課堂冒險', 'ㄎㄜˋ ㄊㄤˊ ㄇㄠˋ ㄒㄧㄢˇ'],
    ['本局完成', 'ㄅㄣˇ ㄐㄩˊ ㄨㄢˊ ㄔㄥˊ'],
    ['點數確認中', 'ㄉㄧㄢˇ ㄕㄨˋ ㄑㄩㄝˋ ㄖㄣˋ ㄓㄨㄥ'],
    ['確認中', 'ㄑㄩㄝˋ ㄖㄣˋ ㄓㄨㄥ'],
    ['紀錄尚未送出', 'ㄐㄧˋ ㄌㄨˋ ㄕㄤˋ ㄨㄟˋ ㄙㄨㄥˋ ㄔㄨ'],
    ['請老師協助', 'ㄑㄧㄥˇ ㄌㄠˇ ㄕ ㄒㄧㄝˊ ㄓㄨˋ'],
    ['點數尚未確認', 'ㄉㄧㄢˇ ㄕㄨˋ ㄕㄤˋ ㄨㄟˋ ㄑㄩㄝˋ ㄖㄣˋ'],
    ['這題已集過點', 'ㄓㄜˋ ㄊㄧˊ ㄧˇ ㄐㄧˊ ㄍㄨㄛˋ ㄉㄧㄢˇ'],
    ['累積點數', 'ㄌㄟˇ ㄐㄧ ㄉㄧㄢˇ ㄕㄨˋ'],
    ['我的點數', 'ㄨㄛˇ ˙ㄉㄜ ㄉㄧㄢˇ ㄕㄨˋ'],
    ['目前位置', 'ㄇㄨˋ ㄑㄧㄢˊ ㄨㄟˋ ㄓˋ'],
    ['更換角色', 'ㄍㄥ ㄏㄨㄢˋ ㄐㄩㄝˊ ㄙㄜˋ'],
    ['重新開始', 'ㄔㄨㄥˊ ㄒㄧㄣ ㄎㄞ ㄕˇ'],
    ['自由試玩', 'ㄗˋ ㄧㄡˊ ㄕˋ ㄨㄢˊ'],
    ['查看紀錄', 'ㄔㄚˊ ㄎㄢˋ ㄐㄧˋ ㄌㄨˋ'],
    ['紀錄詳情', 'ㄐㄧˋ ㄌㄨˋ ㄒㄧㄤˊ ㄑㄧㄥˊ'],
    ['查看結果', 'ㄔㄚˊ ㄎㄢˋ ㄐㄧㄝˊ ㄍㄨㄛˇ'],
    ['正確答案', 'ㄓㄥˋ ㄑㄩㄝˋ ㄉㄚˊ ㄢˋ'],
    ['資料來源', 'ㄗ ㄌㄧㄠˋ ㄌㄞˊ ㄩㄢˊ'],
    ['答對了', 'ㄉㄚˊ ㄉㄨㄟˋ ˙ㄌㄜ'],
    ['再試一次', 'ㄗㄞˋ ㄕˋ ㄧ ㄘˋ'],
    ['請稍候', 'ㄑㄧㄥˇ ㄕㄠ ㄏㄡˋ'],
    ['下一位', 'ㄒㄧㄚˋ ㄧ ㄨㄟˋ'],
    ['返回', 'ㄈㄢˇ ㄏㄨㄟˊ'],
    ['繼續', 'ㄐㄧˋ ㄒㄩˋ'],
    ['出發', 'ㄔㄨ ㄈㄚ'],
    ['設定', 'ㄕㄜˋ ㄉㄧㄥˋ'],
    ['聲音', 'ㄕㄥ ㄧㄣ'],
    ['多挑戰一題', 'ㄉㄨㄛ ㄊㄧㄠˇ ㄓㄢˋ ㄧ ㄊㄧˊ'],
    ['完成兩題後', 'ㄨㄢˊ ㄔㄥˊ ㄌㄧㄤˇ ㄊㄧˊ ㄏㄡˋ'],
    ['再挑戰一題', 'ㄗㄞˋ ㄊㄧㄠˇ ㄓㄢˋ ㄧ ㄊㄧˊ'],
    ['加碼挑戰', 'ㄐㄧㄚ ㄇㄚˇ ㄊㄧㄠˇ ㄓㄢˋ'],
    ['挑戰', 'ㄊㄧㄠˇ ㄓㄢˋ'],
    ['答對', 'ㄉㄚˊ ㄉㄨㄟˋ'],
    ['報到', 'ㄅㄠˋ ㄉㄠˋ'],
    ['座號', 'ㄗㄨㄛˋ ㄏㄠˋ'],
    ['年級', 'ㄋㄧㄢˊ ㄐㄧˊ'],
    ['班級', 'ㄅㄢ ㄐㄧˊ'],
    ['起點', 'ㄑㄧˇ ㄉㄧㄢˇ'],
    ['機會', 'ㄐㄧ ㄏㄨㄟˋ'],
    ['命運', 'ㄇㄧㄥˋ ㄩㄣˋ'],
    // Small fragments used beside changing numeric values.
    ['題', 'ㄊㄧˊ'],
    ['班', 'ㄅㄢ'],
    ['號', 'ㄏㄠˋ'],
    ['第', 'ㄉㄧˋ'],
    ['次', 'ㄘˋ'],
    ['點', 'ㄉㄧㄢˇ'],
    ['已完成', 'ㄧˇ ㄨㄢˊ ㄔㄥˊ'],
    ['本次', 'ㄅㄣˇ ㄘˋ'],
    ['本局', 'ㄅㄣˇ ㄐㄩˊ'],
    ['累積', 'ㄌㄟˇ ㄐㄧ'],
    ['點數', 'ㄉㄧㄢˇ ㄕㄨˋ'],
    ['完成', 'ㄨㄢˊ ㄔㄥˊ'],
    ['確認', 'ㄑㄩㄝˋ ㄖㄣˋ'],
    ['低年級', 'ㄉㄧ ㄋㄧㄢˊ ㄐㄧˊ'],
    ['選擇角色', 'ㄒㄩㄢˇ ㄗㄜˊ ㄐㄩㄝˊ ㄙㄜˋ'],
    ['先選擇班級', 'ㄒㄧㄢ ㄒㄩㄢˇ ㄗㄜˊ ㄅㄢ ㄐㄧˊ'],
    ['先選擇年級', 'ㄒㄧㄢ ㄒㄩㄢˇ ㄗㄜˊ ㄋㄧㄢˊ ㄐㄧˊ'],
    ['選擇', 'ㄒㄩㄢˇ ㄗㄜˊ'],
    ['冒險家', 'ㄇㄠˋ ㄒㄧㄢˇ ㄐㄧㄚ'],
    ['冒險', 'ㄇㄠˋ ㄒㄧㄢˇ'],
    ['夥伴', 'ㄏㄨㄛˇ ㄅㄢˋ'],
    ['聲音開啟', 'ㄕㄥ ㄧㄣ ㄎㄞ ㄑㄧˇ'],
    ['聲音關閉', 'ㄕㄥ ㄧㄣ ㄍㄨㄢ ㄅㄧˋ'],
    ['開啟', 'ㄎㄞ ㄑㄧˇ'],
    ['關閉', 'ㄍㄨㄢ ㄅㄧˋ'],
    ['音效', 'ㄧㄣ ㄒㄧㄠˋ'],
    ['配樂', 'ㄆㄟˋ ㄩㄝˋ'],
    ['音量', 'ㄧㄣ ㄌㄧㄤˋ'],
    ['暫停', 'ㄓㄢˋ ㄊㄧㄥˊ'],
    ['播放', 'ㄅㄛˋ ㄈㄤˋ'],
    ['重播角色台詞', 'ㄔㄨㄥˊ ㄅㄛˋ ㄐㄩㄝˊ ㄙㄜˋ ㄊㄞˊ ㄘˊ'],
    ['重播台詞', 'ㄔㄨㄥˊ ㄅㄛˋ ㄊㄞˊ ㄘˊ'],
    ['遊戲', 'ㄧㄡˊ ㄒㄧˋ'],
    ['棋盤', 'ㄑㄧˊ ㄆㄢˊ']
  ];

  const words = phraseReadings.map(([word, sounds]) => {
    const readings = sounds.split(' ');
    return { word, values: Array.from(word, (text, i) => ({ text, zhuyin: readings[i] || '' })) };
  }).sort((a, b) => b.word.length - a.word.length);
  const clone = values => values.map(({ text, zhuyin }) => ({ text, zhuyin }));
  const tileNames = new Map();
  const bank = typeof BANK !== 'undefined' && Array.isArray(BANK) ? BANK : [];
  for (const question of bank) {
    const values = question.level === 'L' && question.zhuyin?.tile_name;
    if (!Array.isArray(values) || values.map(token => token.text).join('') !== question.tile_name) continue;
    if (!tileNames.has(question.tile_name)) tileNames.set(question.tile_name, clone(values));
  }

  function tokens(value) {
    const text = String(value ?? '');
    // A whole tile name always uses the teacher-approved question-bank reading.
    if (tileNames.has(text)) return clone(tileNames.get(text));
    const result = [];
    let offset = 0;
    while (offset < text.length) {
      const match = words.find(entry => text.startsWith(entry.word, offset));
      if (match) {
        result.push(...clone(match.values));
        offset += match.word.length;
      } else {
        const character = String.fromCodePoint(text.codePointAt(offset));
        result.push({ text: character, zhuyin: '' });
        offset += character.length;
      }
    }
    return result;
  }

  const rendered = new WeakMap();
  function label(element, value, enabled = typeof usesZhuyin === 'function' && usesZhuyin()) {
    if (!element) return element;
    const text = String(value ?? '');
    const doc = element.ownerDocument || root.document;
    const classroom = doc?.body?.classList.contains('classroom') || doc?.body?.classList.contains('onlineClassroom');
    const annotate = !!enabled && !classroom;
    const previous = rendered.get(element);
    if (previous && previous.text === text && previous.annotate === annotate
      && previous.firstChild === element.firstChild && previous.count === element.childNodes.length) return element;

    const span = (className, content) => {
      const node = doc.createElement('span');
      node.className = className;
      if (content !== undefined) node.textContent = content;
      return node;
    };
    let hasPhonetics = false;
    if (!annotate) element.textContent = text;
    else {
      const children = tokens(text).map(token => {
        if (!token.zhuyin) return doc.createTextNode(token.text);
        hasPhonetics = true;
        const unit = span('unit'), han = span('han', token.text), phon = span('phon'), syll = span('syll');
        const tone = Array.from(token.zhuyin).find(symbol => '˙ˊˇˋ'.includes(symbol));
        phon.setAttribute('aria-hidden', 'true');
        if (tone === '˙') phon.append(span('light', tone));
        for (const symbol of token.zhuyin.replace(/[˙ˊˇˋ\s]/g, '')) syll.append(span('', symbol));
        phon.append(syll);
        if (tone && tone !== '˙') phon.append(span('tone', tone));
        unit.append(han, phon);
        return unit;
      });
      element.replaceChildren(...children);
    }
    element.classList.toggle('studentReadingLabel', hasPhonetics);
    rendered.set(element, { text, annotate, firstChild: element.firstChild, count: element.childNodes.length });
    return element;
  }

  root.NAStudentReading = Object.freeze({ label, tokens });
})(typeof globalThis !== 'undefined' ? globalThis : window);
