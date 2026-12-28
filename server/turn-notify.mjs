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
  const limit = next ? 33 : 37, interval = next ? 78 : 182;
  const deadline = Date.now() + (next ? 2700 : 6700);
  try {
    for (let i = 0; i < limit && Date.now() < deadline; i++) {
      if (signal?.aborted) return 'cancelled';
      const hint = await cache.match(key);
      if (hint && Number(await hint.text()) > revision) return 'signal';
      if (i + 1 < limit) await sleep(interval);
    }
    return 'timeout';
  } catch { return 'unavailable'; }
}
