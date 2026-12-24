'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/game/results-panel.js'), 'utf8');

// A small DOM double runs the complete production module. Native dialog opening,
// queued close events and focus are observable; markup insertion is forbidden.
function harness() {
  const closeEvents = [];
  const focusEvents = [];
  const document = { activeElement: null };
  class Element {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attributes = {};
      this.dataset = {};
      this.listeners = {};
      this.className = '';
      this.hidden = false;
      this.disabled = false;
      this.open = false;
      this.scrollTop = 0;
      this.showCount = 0;
      this.closeCount = 0;
      this._text = '';
    }
    get isConnected() { return this === document.body || Boolean(this.parentNode?.isConnected); }
    get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
    set textContent(value) {
      this._text = String(value ?? '');
      this.children.forEach(child => { child.parentNode = null; });
      this.children = [];
    }
    set innerHTML(_) { throw new Error('Results must render with textContent, not HTML.'); }
    append(...children) {
      for (const child of children) { child.parentNode = this; this.children.push(child); }
    }
    replaceChildren(...children) { this.textContent = ''; this.append(...children); }
    remove() {
      if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this);
      this.parentNode = null;
    }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    addEventListener(type, callback) { (this.listeners[type] ||= []).push(callback); }
    dispatch(type) {
      const event = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      for (const callback of this.listeners[type] || []) callback(event);
      return event;
    }
    click() { if (!this.disabled) this.dispatch('click'); }
    closest(selector) {
      assert.equal(selector, '[hidden], [inert]');
      for (let node = this; node; node = node.parentNode) {
        if (node.hidden || node.attributes.inert !== undefined) return node;
      }
      return null;
    }
    getClientRects() { return this.isConnected && !this.closest('[hidden], [inert]') ? [{}] : []; }
    focus() { document.activeElement = this; focusEvents.push(this); }
    showModal() {
      assert.equal(this.tagName, 'DIALOG');
      assert.equal(this.open, false, 'An open dialog must not be reopened during polling');
      this.showCount += 1;
      this.open = true;
    }
    close() {
      if (!this.open) return;
      this.open = false;
      this.closeCount += 1;
      closeEvents.push(() => this.dispatch('close'));
    }
  }
  document.body = new Element('body');
  document.activeElement = document.body;
  document.createElement = tag => new Element(tag);
  const descendants = node => node.children.flatMap(child => [child, ...descendants(child)]);
  const byClass = name => descendants(document.body).find(node => node.className.split(/\s+/).includes(name));
  const byId = id => descendants(document.body).find(node => node.id === id);
  const makeButton = () => {
    const node = new Element('button');
    document.body.append(node);
    return node;
  };
  const context = vm.createContext({ document, window: {} });
  vm.runInContext(source, context, { filename: 'results-panel.js' });
  return {
    api: context.window.NAResults, document, byClass, byId, descendants, makeButton, focusEvents,
    flushCloseEvents() { while (closeEvents.length) closeEvents.shift()(); }
  };
}

const result = (overrides = {}) => ({
  key: 'flash-test-1', title: '冒險完成！', eyebrow: '下課快閃', identity: '試玩冒險家',
  stats: [{ label: '答對題數', value: '1／2' }, { label: '本次點數', value: 0 }],
  message: '閱讀完兩道題目，完成這次冒險。', primaryLabel: '下一位冒險家', ...overrides
});

test('opens an accessible native modal, shows zero values, and focuses the result heading', () => {
  const h = harness();
  const trigger = h.makeButton(); trigger.focus();
  const dialog = h.api.show(result());
  assert.equal(h.api.isOpen(), true);
  assert.equal(dialog.showCount, 1);
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.equal(dialog.getAttribute('aria-labelledby'), 'naResultsTitle');
  assert.equal(dialog.getAttribute('aria-describedby'), 'naResultsIdentity naResultsMessage');
  assert.equal(h.document.activeElement, h.byId('naResultsTitle'));
  assert.equal(h.byId('naResultsTitle').textContent, '冒險完成！');
  assert.equal(h.byClass('na-results-stats').children[1].children[1].textContent, '0');
  assert.equal(h.byClass('na-results-secondary').textContent, '返回棋盤');
});

test('renders supplied labels, values and descriptions as literal text', () => {
  const h = harness();
  const attack = '<img src=x onerror="window.gameState=0">';
  const dialog = h.api.show(result({ title: attack, identity: attack, message: attack,
    stats: [{ label: attack, value: attack }], primaryLabel: attack, secondaryLabel: attack }));
  assert.equal(h.byId('naResultsTitle').textContent, attack);
  assert.equal(h.byClass('na-results-stat').children[0].textContent, attack);
  assert.equal(h.byClass('na-results-stat').children[1].textContent, attack);
  assert.equal(h.byClass('na-results-primary').textContent, attack);
  assert.equal(h.descendants(dialog).some(node => node.tagName === 'IMG' || node.tagName === 'SCRIPT'), false);
});

test('updates an open key without another showModal, focus change or scroll reset', () => {
  const h = harness();
  let selected = '';
  const dialog = h.api.show(result({ onPrimary() { selected = 'old'; } }));
  h.byClass('na-results-secondary').focus();
  h.byClass('na-results-body').scrollTop = 160;
  const priorFocusCount = h.focusEvents.length;
  h.api.show(result({ stats: [{ label: '答對題數', value: '2／2' }], onPrimary() { selected = 'new'; } }));
  assert.equal(dialog.showCount, 1);
  assert.equal(h.focusEvents.length, priorFocusCount);
  assert.equal(h.document.activeElement, h.byClass('na-results-secondary'));
  assert.equal(h.byClass('na-results-body').scrollTop, 160);
  assert.equal(h.byClass('na-results-stat').children[1].textContent, '2／2');
  h.byClass('na-results-primary').click();
  assert.equal(selected, 'new', 'Updated callbacks must replace stale game actions');
});

test('Escape only closes and restores focus; an explicit show reopens the same closed key', () => {
  const h = harness();
  const trigger = h.makeButton(); trigger.focus();
  let mutations = 0;
  const options = result({ onPrimary() { mutations++; }, onSecondary() { mutations++; } });
  const dialog = h.api.show(options);
  const cancel = dialog.dispatch('cancel');
  assert.equal(cancel.defaultPrevented, true);
  assert.equal(h.api.isOpen(), false);
  assert.equal(h.document.activeElement, trigger);
  assert.equal(mutations, 0);
  h.flushCloseEvents();
  assert.equal(h.api.isOpen(), false, 'A queued close event must not reopen results');
  h.api.show(options);
  assert.equal(dialog.showCount, 2);
  assert.equal(h.api.isOpen(), true);
  assert.equal(h.descendants(h.document.body).filter(node => node.tagName === 'DIALOG').length, 1);
});

test('primary hides and returns focus before calling the next action, and ignores repeated clicks', () => {
  const h = harness();
  const trigger = h.makeButton(); trigger.focus();
  let calls = 0;
  h.api.show(result({ onPrimary() {
    calls++;
    assert.equal(h.api.isOpen(), false);
    assert.equal(h.document.activeElement, trigger);
  } }));
  const primary = h.byClass('na-results-primary');
  primary.click(); primary.click();
  assert.equal(calls, 1);
});

test('secondary closes before its callback, while the header close never invokes either callback', () => {
  const h = harness();
  const trigger = h.makeButton(); trigger.focus();
  let calls = 0;
  const options = result({ onPrimary() { throw new Error('Unexpected primary action'); }, onSecondary() {
    assert.equal(h.api.isOpen(), false);
    assert.equal(h.document.activeElement, trigger);
    calls++;
  } });
  h.api.show(options); h.byClass('na-results-secondary').click();
  assert.equal(calls, 1);
  h.api.show(options); h.byClass('na-results-close').click();
  assert.equal(calls, 1);
  assert.equal(h.api.isOpen(), false);
  assert.equal(h.document.activeElement, trigger);
});

test('explicit returnFocus supports an opener that disappears with the question overlay', () => {
  const h = harness();
  const questionButton = h.makeButton(); questionButton.focus(); questionButton.hidden = true;
  const visibleResultsButton = h.makeButton();
  h.api.show(result({ returnFocus: visibleResultsButton }));
  h.api.hide();
  assert.equal(h.document.activeElement, visibleResultsButton);
  assert.equal(h.focusEvents.filter(node => node === questionButton).length, 1);
});

test('a removed or hidden return target is not focused, and closing before first show is safe', () => {
  const h = harness();
  h.api.hide(); h.api.reset();
  assert.equal(h.api.isOpen(), false);
  for (const hidden of [false, true]) {
    const trigger = h.makeButton(); trigger.focus();
    h.api.show(result({ returnFocus: trigger }));
    if (hidden) trigger.hidden = true; else trigger.remove();
    const focusCount = h.focusEvents.length;
    h.api.hide();
    assert.equal(h.focusEvents.length, focusCount);
  }
});

test('reset clears the old action, and a queued close cannot steal focus from a reopened panel', () => {
  const h = harness();
  const trigger = h.makeButton(); trigger.focus();
  let oldCalls = 0;
  const dialog = h.api.show(result({ onPrimary() { oldCalls++; } }));
  h.api.reset();
  h.byClass('na-results-primary').click();
  assert.equal(oldCalls, 0);
  assert.equal(dialog.dataset.resultKey, '');
  h.api.show(result({ key: 'new-stage', identity: '', message: '', stats: [] }));
  const heading = h.byId('naResultsTitle');
  h.flushCloseEvents();
  assert.equal(h.document.activeElement, heading);
  assert.equal(h.api.isOpen(), true);
  assert.equal(dialog.dataset.resultKey, 'new-stage');
  assert.equal(h.byClass('na-results-identity').hidden, true);
  assert.equal(h.byClass('na-results-message').hidden, true);
  assert.equal(h.byClass('na-results-stats').hidden, true);
  assert.equal(dialog.getAttribute('aria-describedby'), null);
  h.byClass('na-results-primary').click();
  assert.equal(oldCalls, 0);
});
