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

  function createRoute(coords, startIndex, signedSteps, vehicle) {
    const profile = profiles[vehicle] || profiles.scooter;
    const count = Math.abs(signedSteps);
    const sign = Math.sign(signedSteps);
    const index = i => ((startIndex + i * sign) % coords.length + coords.length) % coords.length;
    const tile = i => coords[index(i)];
    const durationMs = count ? Math.min(4000, profile.startStopMs + profile.msPerTile * count) : 0;
    const ramp = Math.min(0.32, profile.startStopMs / (durationMs || 1));

    function sample(t) {
      if (!count || t <= 0 || t >= 1) {
        const passed = t >= 1 ? count : 0;
        const [x, y] = tile(passed);
        return { x: x + 0.5, y: y + 0.5, passed, lean: 0 };
      }
      const distance = count * progress(t, ramp);
      const passed = Math.min(count - 1, Math.floor(distance));
      const [ax, ay] = tile(passed);
      const [bx, by] = tile(passed + 1);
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
          x = cx + radius * ((px - cx) * (1 - u) ** 2 + (nx - cx) * u ** 2);
          y = cy + radius * ((py - cy) * (1 - u) ** 2 + (ny - cy) * u ** 2);
        }
      }
      // A slight rotation about the axle never offsets the point of contact.
      const phase = profile.hz ? profile.hz * durationMs / 1000 : 1;
      const lean = sign * profile.tilt * Math.sin(Math.PI * t) * Math.sin(2 * Math.PI * phase * t);
      return { x: x + 0.5, y: y + 0.5, passed, lean };
    }
    return { durationMs, endIndex: index(count), sample };
  }

  const api = Object.freeze({ createRoute });
  root.NAVehicleMotion = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
