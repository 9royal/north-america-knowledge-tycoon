// One edge-local, short-lived number per incoming seat. This is only a wake-up
// hint. Never put credentials, room snapshots, answers or names in Cache API.
export async function publishTurn(cache, key, revision) {
  try {
    await cache.put(key, new Response(String(revision), {
      headers: { 'Cache-Control': 'public, max-age=30', 'Content-Type': 'text/plain' }
    }));
  } catch { /* Committed turns must succeed even when the hint is lost. */ }
}

export async function waitForTurn(cache, key, revision, next, signal, sleep = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  // Leave headroom for settings, authorization, heartbeat CAS and conflicts.
  // No DB call in this loop. A miss (including another PoP) always times out.
  // A seat originally two or more turns away can become next while this
  // request is still open. Spend more of the same 37 probes late in that
  // wait. Total sleep is unchanged for observers (6552ms) and at least
  // the old 2496ms for the next seat. No extra timeout-driven DB reads.
  // Keep reading watches open longer across long passages, without
  // additional probes or another in-flight request for the same seat.
  const reading = next === 'reading';
  const limit = 37;
  // A freshly started class reading period cannot settle for 15s. Space
  // early probes, then listen closely before students can submit.
  const locked = next === 'locked';
  // Private watches receive both the question and the committed answer.
  // Spread simultaneous seat renewals without adding cache probes. The
  // successor stays on a short cadence even through long reading periods.
  const privatePeer = next === 'peer';
  const privateNext = next === 'successor';
  const interval = privatePeer ? 225 + Math.floor(Math.random()*24)
    : privateNext ? 125 + Math.floor(Math.random()*13) : 0;
  const deadline = Date.now() + (locked ? 22500 : interval ? interval*36 + 250 : reading ? 3450 : next ? 2700 : 6700);
  try {
    for (let i = 0; i < limit && Date.now() < deadline; i++) {
      if (signal?.aborted) return 'cancelled';
      const hint = await cache.match(key);
      if (hint) {
        const version = hint.headers.get('X-NA-Delivery');
        if (version && Number(version) > revision) return hint;
        if (!version && Number(await hint.text()) > revision) return 'signal';
        if (version) await hint.body?.cancel();
      }
      if (i + 1 < limit) await sleep(locked ? (i < 8 ? 1500 : 335 + Math.floor(Math.random()*30)) : interval || (reading ? 90 : next ? 70 : i < 12 ? 350 : 98));
    }
    return 'timeout';
  } catch { return 'unavailable'; }
}

// Only a newly issued watch may use the slow early probes. A renewal
// after a timeout must listen at the normal next-seat cadence.
export function readingCadence(ageMs) {
  return ageMs >= 0 && ageMs < 1500 ? 'locked' : 'successor';
}
