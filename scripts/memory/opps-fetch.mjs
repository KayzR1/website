// Fetching a listing's own page safely: https only, a short timeout, a size limit, and never an address on a private network (each redirect is checked too).
import dns from 'node:dns/promises';
import net from 'node:net';

const MAX_BYTES = 1_500_000, TIMEOUT_MS = 10_000, MAX_REDIRECTS = 3;
export function isPrivate(ip) {
  if (net.isIPv6(ip)) { const v = ip.toLowerCase(); if (v.startsWith('::ffff:')) return isPrivate(v.slice(7)); return v === '::1' || v === '::' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v); }
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}
// -> { status: number | 'blocked' | 'error', html: string }. lookup and get can be replaced in tests.
export async function fetchPage(url, { lookup = (h) => dns.lookup(h, { all: true }), get = fetch } = {}) {
  let u; try { u = new URL(url); } catch { return { status: 'blocked', html: '' }; }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (u.protocol !== 'https:' || u.username || u.password) return { status: 'blocked', html: '' };
    try { const ips = net.isIP(u.hostname) ? [{ address: u.hostname }] : await lookup(u.hostname); if (!ips.length || ips.some((i) => isPrivate(i.address))) return { status: 'blocked', html: '' }; } catch { return { status: 'error', html: '' }; }
    let r; try { r = await get(u.href, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': 'Mozilla/5.0 (compatible; CortexFinder; personal use)', accept: 'text/html' } }); } catch { return { status: 'error', html: '' }; }
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { try { u = new URL(r.headers.get('location'), u); } catch { return { status: 'blocked', html: '' }; } continue; }
    if (!r.ok) return { status: r.status, html: '' };
    if (!/html|text/.test(r.headers.get('content-type') || 'text/html')) return { status: r.status, html: '' };
    const chunks = []; let n = 0; try { for await (const c of r.body) { n += c.length; if (n > MAX_BYTES) break; chunks.push(c); } } catch { return { status: 'error', html: '' }; }
    return { status: r.status, html: Buffer.concat(chunks).toString('utf8') };
  }
  return { status: 'blocked', html: '' };
}
