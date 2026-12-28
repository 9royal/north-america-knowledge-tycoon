(function (root) {
  'use strict';

  const profiles = {
    scooter:    { msPerTile: 194, startStopMs: 208, tilt: 0.009, hz: 0 },
    snowmobile: { msPerTile: 134, startStopMs: 145, tilt: 0.007, hz: 7 },
    jeep:       { msPerTile: 157, startStopMs: 192, tilt: 0.005, hz: 3 }
  };

  // Integrate a ramp-up, constant-speed cruise and ramp-down over the entire roll.
  function progress(t, ramp) {
    if (t > 0.5) return 1 - progress(1 - t, ramp);
    if (t >= ramp) return (t - ramp / 2) / (1 - ramp);
    const u = t / ramp;
    return ramp * u * u * u * (1 - u / 2) / (1 - ramp);
  }

  // Project the board tangent, not the raw grid axis. A decrease in board Y
  // goes up-right on screen. At a vertical tangent keep the previous facing.
  function heading(dx, dy, previous = 1) {
    const x = (dx - dy) * 59, y = (dx + dy) * 32;
    return { facing: Math.sign(x) || previous, angle: Math.atan2(y, x) };
  }

  function tileHeading(coords, index, step = 1) {
    const [x, y] = coords[index];
    const [u, v] = coords[(index + step + coords.length) % coords.length];
    return heading(u - x, v - y);
  }

  function createRoute(coords, startIndex, signedSteps, vehicle) {
    const profile = profiles[vehicle] || profiles.scooter;
    const count = Math.abs(signedSteps);
    const sign = Math.sign(signedSteps);
    const index = i => ((startIndex + i * sign) % coords.length + coords.length) % coords.length;
    const tile = i => coords[index(i)];
    const durationMs = count ? Math.min(4000, profile.startStopMs + profile.msPerTile * count) : 0;
    const ramp = Math.min(0.32, profile.startStopMs / (durationMs || 1));

    function sample(t, pose) {
      if (!count || t <= 0 || t >= 1) {
        const passed = t >= 1 ? count : 0;
        const [x, y] = tile(passed);
        if (pose && count) {
          const a = tile(passed ? count - 1 : 0), b = tile(passed ? count : 1);
          Object.assign(pose, heading(b[0]-a[0], b[1]-a[1]));
        }
        return { x: x + 0.5, y: y + 0.5, passed, lean: 0 };
      }
      const distance = count * progress(t, ramp);
      const passed = Math.min(count - 1, Math.floor(distance));
      const [ax, ay] = tile(passed);
      const [bx, by] = tile(passed + 1);
      let dx = bx - ax, dy = by - ay;
      const fraction = distance - passed;
      let x = ax + (bx - ax) * fraction;
      let y = ay + (by - ay) * fraction;

      // A quadratic bend stays inside the corner tile, tangent to both lanes.
      const corner = Math.round(distance);
      const radius = 0.36;
      if (corner > 0 && corner < count && Math.abs(distance - corner) < radius) {
        const [px, py] = tile(corner - 1);
        const [cx, cy] = tile(corner);
        const [nx, ny] = tile(corner + 1);
        if (px !== nx && py !== ny) {
          const u = 0.5 + (distance - corner) / (2 * radius);
          dx = (cx - px) * (1 - u) + (nx - cx) * u;
          dy = (cy - py) * (1 - u) + (ny - cy) * u;
          x = cx + radius * ((px - cx) * (1 - u) ** 2 + (nx - cx) * u ** 2);
          y = cy + radius * ((py - cy) * (1 - u) ** 2 + (ny - cy) * u ** 2);
        }
      }
      if (pose) Object.assign(pose, heading(dx, dy, pose.facing));
      // A slight rotation about the axle never offsets the point of contact.
      const phase = profile.hz ? profile.hz * durationMs / 1000 : 1;
      const lean = sign * profile.tilt * Math.sin(Math.PI * t) * Math.sin(2 * Math.PI * phase * t);
      return { x: x + 0.5, y: y + 0.5, passed, lean };
    }
    return { durationMs, endIndex: index(count), sample };
  }

  const api = Object.freeze({ createRoute, heading, tileHeading });
  root.NAVehicleMotion = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
