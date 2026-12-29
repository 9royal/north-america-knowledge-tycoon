'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('reuse tiles during movement, never cache players or skip terrain invalidation', () => {
  const src = fs.readFileSync(require.resolve('../public/game/legacy-game.js'), 'utf8');
  const events = [];
  const frame = { layer: '' };
  const ground = { layer: '', getContext: () => ({
    clearRect() { ground.layer = ''; },
    drawImage(source) { ground.layer = source.layer; }
  }) };
  const ctx = vm.createContext({
    pos: 0, coords: [[0, 0], [0, 1]], groundReady: false, c: frame, ground,
    $: () => ({ hidden: true }), P() {},
    terrain() { ground.layer = 'land'; ctx.groundReady = true; },
    g: { clearRect() { frame.layer = ''; }, drawImage(source) { frame.layer = source.layer; } },
    NAClassroomScene: { drawGround(source, dirty) {
      if (dirty) assert.equal(source.layer, 'land');
      return true;
    } },
    window: { NAVehicleUI: { drawPlayers(g, p, coords, motion) {
      assert.equal(frame.layer, 'tiles' + ctx.pos);
      events.push(motion.hop);
      frame.layer = 'players';
      return true;
    } } },
    paintTiles() { events.push('paint'); frame.layer = 'tiles' + ctx.pos; }
  });
  vm.runInContext('let cachedTilePosition=-1;\n' + src.slice(src.indexOf('function render(x='), src.indexOf('chars.forEach((n,i)=>')), ctx);
  ctx.render();
  ctx.render(0, 0, 1);
  ctx.pos = 1;
  ctx.render();
  ctx.groundReady = false;
  ctx.render();
  assert.deepEqual(events, ['paint', 0, 1, 'paint', 0, 'paint', 0]);
  assert.equal(ground.layer, 'tiles1');
});
