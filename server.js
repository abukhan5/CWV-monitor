import http from 'node:http';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWED_SITESPEED, FORM_FACTORS, REPORTS_DIR, addPages, db, deletePages, getSettings, history, overview, saveSettings } from './lib/store.js';
import { SITESPEED_VERSION, isRunning, runPhase, startRun, tick } from './lib/runner.js';

const PORT = Number(process.env.PORT || 3000);
const MAX_PAGES = Number(process.env.MAX_PAGES || 2000);
const PASSWORD = process.env.ADMIN_PASSWORD || '';
const LOCKED = PASSWORD.length < 10;
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };
const SESSION_MS = 14 * 864e5;

const sha = s => createHash('sha256').update(s).digest();
const secret = createHmac('sha256', PASSWORD).update('cwv-monitor-session').digest();
const sign = exp => createHmac('sha256', secret).update(String(exp)).digest('base64url');
const same = (a, b) => timingSafeEqual(sha(a), sha(b));

function signedIn(req) {
  const m = /(?:^|;\s*)cwv=(\d+)\.([\w-]+)/.exec(req.headers.cookie || '');
  return !LOCKED && !!m && Number(m[1]) > Date.now() && same(m[2], sign(m[1]));
}

const fails = new Map();
const clientIp = req => String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress;
function blocked(ip) {
  const f = fails.get(ip);
  if (f && f.until < Date.now()) fails.delete(ip);
  return (fails.get(ip)?.n ?? 0) >= 8;
}

const send = (res, status, body, headers = {}) => {
  const json = typeof body !== 'string';
  res.writeHead(status, { 'Content-Type': json ? TYPES['.json'] : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(json ? JSON.stringify(body) : body);
};
const err = (status, message) => Object.assign(new Error(message), { status });

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 3e6) throw err(413, 'That list is too large. Send it in smaller parts.');
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw err(400, 'That is not valid JSON.'); }
}

function file(res, root, rel, headers = {}) {
  let full;
  try { full = path.resolve(root, '.' + path.posix.normalize('/' + decodeURIComponent(rel))); } catch { return send(res, 400, 'Bad path'); }
  if (full !== root && !full.startsWith(root + path.sep)) return send(res, 404, 'Not found');
  try {
    if (statSync(full).isDirectory()) full = path.join(full, 'index.html');
    const size = statSync(full).size;
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream', 'Content-Length': size, 'Cache-Control': 'private, no-cache', ...headers });
    createReadStream(full).pipe(res);
  } catch { send(res, 404, 'Not found'); }
}

const formFactor = q => {
  const f = q.get('ff') || 'PHONE';
  if (!FORM_FACTORS.includes(f)) throw err(400, 'Unknown device type.');
  return f;
};

const api = {
  'GET /api/status': () => ({
    keySet: Boolean(process.env.CRUX_API_KEY), running: isRunning(), phase: runPhase(), version: SITESPEED_VERSION, maxPages: MAX_PAGES,
    settings: getSettings(), allowed: ALLOWED_SITESPEED,
    runs: db.prepare('SELECT id, trigger, status, started_at, finished_at, total, done, ok, nodata, failed, reports FROM runs ORDER BY id DESC LIMIT 30').all()
      .map(r => ({ ...r, reports: JSON.parse(r.reports) }))
  }),
  'GET /api/overview': q => overview(formFactor(q)),
  'GET /api/history': q => history(q.get('scope') === 'origin' ? 'origin' : 'url', q.get('target') || '', formFactor(q)),
  'GET /api/log': q => ({ log: db.prepare('SELECT log FROM runs WHERE id = ?').get(Number(q.get('id')) || 0)?.log ?? '' }),
  'POST /api/pages': (q, b) => addPages(b.text ?? '', MAX_PAGES),
  'POST /api/pages/delete': (q, b) => {
    if (isRunning()) throw err(409, 'Wait for the current check to finish, then remove pages.');
    return { removed: deletePages((Array.isArray(b.ids) ? b.ids : []).filter(Number.isInteger)) };
  },
  'POST /api/settings': (q, b) => saveSettings(b),
  'POST /api/run': (q, b) => ({ id: startRun('manual', Array.isArray(b.ids) && b.ids.length ? b.ids : undefined) })
};

function csv(res, q) {
  const ff = formFactor(q);
  const cell = v => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
  const { pages, domains } = overview(ff);
  const line = (scope, target, d) => [scope, target, ff, d?.status ?? 'not checked', d?.lcp, d?.inp, d?.cls, d?.fcp, d?.ttfb, d?.day].map(cell).join(',');
  send(res, 200, ['scope,target,device,status,lcp_ms,inp_ms,cls,fcp_ms,ttfb_ms,data_until',
    ...domains.map(d => line('domain', d.host, d.data)), ...pages.map(p => line('page', p.url, p.data))].join('\n') + '\n',
  { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="core-web-vitals-${ff.toLowerCase()}.csv"` });
}

const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex');
    if (p === '/healthz') return send(res, 200, { ok: true });
    if (['/login.html', '/login.js', '/style.css'].includes(p) && req.method === 'GET') return file(res, PUBLIC, p, { 'Content-Security-Policy': CSP });
    if (p === '/api/login-state') return send(res, 200, { locked: LOCKED });

    if (req.method === 'POST') {
      // Only this site's own pages may post, and only as JSON.
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== (req.headers['x-forwarded-host'] || req.headers.host)) throw err(403, 'Request blocked: wrong origin.');
      if (!/^application\/json/.test(req.headers['content-type'] || '')) throw err(415, 'Send JSON.');
    }
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    if (p === '/api/login' && req.method === 'POST') {
      const ip = clientIp(req);
      if (LOCKED) throw err(503, 'Set ADMIN_PASSWORD first.');
      if (blocked(ip)) throw err(429, 'Too many attempts. Try again in 15 minutes.');
      if (!same(String((await body(req)).password ?? ''), PASSWORD)) {
        if (fails.size > 5000) fails.clear();
        fails.set(ip, { n: (fails.get(ip)?.n ?? 0) + 1, until: Date.now() + 9e5 });
        throw err(401, 'That password is not right.');
      }
      fails.delete(ip);
      const exp = Date.now() + SESSION_MS;
      return send(res, 200, { ok: true }, { 'Set-Cookie': `cwv=${exp}.${sign(exp)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${secure}` });
    }
    if (p === '/api/logout' && req.method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': 'cwv=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' + secure });

    if (!signedIn(req)) {
      if (p.startsWith('/api/')) throw err(401, 'Sign in first.');
      res.writeHead(302, { Location: '/login.html' });
      return res.end();
    }
    const handler = api[`${req.method} ${p}`];
    if (handler) return send(res, 200, await handler(url.searchParams, req.method === 'POST' ? await body(req) : null));
    if (req.method !== 'GET' && req.method !== 'HEAD') throw err(405, 'Not allowed.');
    if (p === '/export.csv') return csv(res, url.searchParams);
    if (p.startsWith('/reports/')) return file(res, REPORTS_DIR, p.slice(9));
    return file(res, PUBLIC, p, { 'Content-Security-Policy': CSP });
  } catch (e) {
    if (!e.status) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong on the server.' });
    else res.end();
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`CWV monitor on port ${PORT}, sitespeed.io ${SITESPEED_VERSION}`);
  if (LOCKED) console.warn('ADMIN_PASSWORD is missing or shorter than 10 characters: sign-in stays closed until it is set.');
  if (!process.env.CRUX_API_KEY) console.warn('CRUX_API_KEY is not set: checks cannot run yet.');
});
setInterval(() => { try { tick(); } catch (e) { console.error('Schedule:', e.message); } }, 60_000).unref();
setTimeout(() => { try { tick(); } catch (e) { console.error('Schedule:', e.message); } }, 5000).unref();
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { server.close(); setTimeout(() => process.exit(0), 300); });
