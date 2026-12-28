'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../public/game/vehicle-motion.js'), 'utf8');
const browser = {};
vm.runInNewContext(source, browser);
const { createRoute } = browser.NAVehicleMotion;
const coords = Array.from({ length: 32 }, (_, i) =>
  i <= 8 ? [0, 8 - i] : i <= 16 ? [i - 8, 0] : i <= 24 ? [8, i - 16] : [32 - i, 8]);
const vehicles = ['scooter', 'snowmobile', 'jeep'];
const center = (i, passed = 0) => ({ x: coords[i][0] + 0.5, y: coords[i][1] + 0.5, passed, lean: 0 });
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' vs ' + b);

test('browser and CommonJS samplers agree', () => {
  const common = { module: { exports: {} } };
  vm.runInNewContext(source, common);
  const args = [coords, 29, 5, 'scooter'];
  assert.deepEqual({ ...common.module.exports.createRoute(...args).sample(0.42) },
    { ...createRoute(...args).sample(0.42) });
});

test('all starts and dice distances finish centered, including reverse moves across 00', () => {
  for (const vehicle of vehicles) {
    for (let start = 0; start < 32; start++) {
      for (let steps = -18; steps <= 18; steps++) {
        const route = createRoute(coords, start, steps, vehicle);
        const end = (start + steps + 32) % 32;
        assert.equal(route.endIndex, end);
        assert.deepEqual({ ...route.sample(0) }, center(start));
        assert.deepEqual({ ...route.sample(1) }, center(end, Math.abs(steps)));
        assert.equal(route.durationMs === 0, steps === 0);
        if (!steps) assert.deepEqual({ ...route.sample(0.7) }, center(start));
      }
    }
  }
});

test('vehicles glide on the ground, easing only at departure and arrival', () => {
  for (const vehicle of vehicles) {
    const { sample } = createRoute(coords, 1, 6, vehicle);
    const stride = sample(0.49).y - sample(0.5).y;
    assert.ok(stride > 0);
    assert.ok(sample(0).y - sample(0.01).y < stride / 10);
    assert.ok(sample(0.99).y - sample(1).y < stride / 10);
    let maxTilt = 0;
    for (let i = 1; i <= 100; i++) {
      const { x, y, lean } = sample(i / 100);
      const delta = sample((i - 1) / 100).y - y;
      assert.equal(x, 0.5);
      assert.ok(delta > 0);
      if (i > 20 && i <= 80) close(delta, stride);
      maxTilt = Math.max(maxTilt, Math.abs(lean));
    }
    assert.ok(maxTilt > 0 && maxTilt < 0.01);
  }
});

test('all four corners have continuous tangents, stay on the ring and retrace in reverse', () => {
  for (const start of [31, 7, 15, 23]) {
    const { sample } = createRoute(coords, start, 2, 'scooter');
    const reverse = createRoute(coords, (start + 2) % 32, -2, 'scooter');
    const mid = sample(0.5);
    assert.equal(mid.passed, 1);
    for (const axis of ['x', 'y']) {
      const before = mid[axis] - sample(0.49999)[axis];
      const after = sample(0.50001)[axis] - mid[axis];
      assert.ok(Math.abs(before) > 1e-6);
      assert.ok(Math.abs(before - after) < 1e-8);
    }
    for (let i = 0; i <= 100; i++) {
      const { x, y } = sample(i / 100);
      const back = reverse.sample(1 - i / 100);
      close(x, back.x);
      close(y, back.y);
      const edge = Math.min(x - 0.5, y - 0.5, 8.5 - x, 8.5 - y);
      assert.ok(edge >= 0 && edge <= 0.1);
    }
  }
});

test('each vehicle has a distinct pace and tile progress is independent of frame rate', () => {
  const [scooter, snow, jeep] = vehicles.map(id => createRoute(coords, 30, 6, id));
  assert.ok(0 < snow.durationMs && snow.durationMs < jeep.durationMs && jeep.durationMs < scooter.durationMs);
  const route = createRoute(coords, 30, 18, 'jeep');
  const snapshot = route.sample(0.73);
  const passed = new Set();
  let previous = -1;
  for (let i = 0; i <= 300; i++) {
    const frame = route.sample(i / 300);
    assert.ok(frame.passed >= previous);
    previous = frame.passed;
    passed.add(previous);
  }
  assert.deepEqual([...passed], Array.from({ length: 19 }, (_, i) => i));
  assert.deepEqual({ ...route.sample(0.73) }, { ...snapshot });
  assert.deepEqual({ ...route.sample(-1) }, center(30));
  assert.deepEqual({ ...route.sample(1.2) }, center(16, 18));
});

test('each vehicle faces the projected tangent on every edge, bend and reverse crossing', () => {
  for (const vehicle of vehicles) for (let start=0; start<32; start++) {
    for (const steps of [-18,-2,-1,1,2,18]) {
      const route = createRoute(coords, start, steps, vehicle);
      const pose = {};
      for (let i=0; i<=60; i++) {
        const t = i/60;
        route.sample(t,pose);
        const a = route.sample(Math.max(0,t-.0001)), b = route.sample(Math.min(1,t+.0001));
        const x = (b.x-a.x-b.y+a.y)*59, y = (b.x-a.x+b.y-a.y)*32;
        if (Math.abs(x)>1e-10) assert.equal(pose.facing,Math.sign(x));
        assert.ok(x*Math.cos(pose.angle) + y*Math.sin(pose.angle) > 0);
      }
    }
  }
});
