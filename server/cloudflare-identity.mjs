// Standalone Cloudflare edition: never trust identity headers supplied by visitors.
const encoder = new TextEncoder();
function parseBase64Url(part) {
  const raw = atob(part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - part.length % 4) % 4));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
function claims(part) { return JSON.parse(new TextDecoder().decode(parseBase64Url(part))); }
function domain(value) {
  try { const url = new URL(value); return url.protocol === 'https:' && url.hostname.endsWith('.cloudflareaccess.com') && url.pathname === '/' && !url.search && !url.hash ? url.origin : null; }
  catch { return null; }
}
export async function verifiedTeacherRequest(request, env, fetcher = fetch, now = Date.now()) {
  const headers = new Headers(request.headers);
  headers.delete('oai-authenticated-user-id');
  headers.delete('oai-authenticated-user-email');
  const raw = request.headers.get('cf-access-jwt-assertion');
  const issuer = domain(env.ACCESS_TEAM_DOMAIN);
  if (raw && issuer && env.ACCESS_AUD && raw.length < 12000) {
    try {
      const parts = raw.split('.');
      if (parts.length !== 3) throw Error('token');
      const head = claims(parts[0]), payload = claims(parts[1]);
      if (head.alg !== 'RS256' || typeof head.kid !== 'string' || payload.iss !== issuer ||
          !(Array.isArray(payload.aud) ? payload.aud.includes(env.ACCESS_AUD) : payload.aud === env.ACCESS_AUD) ||
          !Number.isFinite(payload.exp) || payload.exp * 1000 <= now ||
          (payload.nbf != null && payload.nbf * 1000 > now) ||
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email || '') ||
          typeof payload.sub !== 'string' || payload.sub.length > 256) throw Error('claims');
      const response = await fetcher(issuer + '/cdn-cgi/access/certs');
      if (!response.ok) throw Error('certs');
      const keys = await response.json();
      const jwk = keys.keys?.find(k => k.kid === head.kid && k.kty === 'RSA' && k.alg === 'RS256');
      if (!jwk) throw Error('key');
      const key = await crypto.subtle.importKey('jwk', jwk, {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'}, false, ['verify']);
      const data = encoder.encode(parts[0] + '.' + parts[1]);
      if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, parseBase64Url(parts[2]), data)) throw Error('signature');
      headers.set('oai-authenticated-user-id', 'cf:' + payload.sub);
      headers.set('oai-authenticated-user-email', payload.email.toLowerCase());
    } catch { /* Fail closed: API will reject teacher actions. */ }
  }
  headers.delete('cf-access-jwt-assertion');
  return new Request(request, {headers});
}
