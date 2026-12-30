import { spawn, execSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
const dir = mkdtempSync(path.join(tmpdir(), 'cwv-')), B = 'http://127.0.0.1:3911', KEY = 'AIzaTESTKEY123';
const root = path.join(import.meta.dirname, '..');
const start = async env => {
  const p = spawn(process.execPath, ['server.js'], { cwd: root, stdio: 'inherit', env: { ...process.env, PORT: 3911, DATA_DIR: dir, RETRY_WAIT_MS: 200, CRUX_GAP_MS: 60, MOCK_LOG: path.join(dir, 'mock.log'), NODE_OPTIONS: `--import ${path.join(root, 'test/mock-crux.mjs')}`, ...env } });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(B + '/healthz')).ok) return p; } catch {} await new Promise(r => setTimeout(r, 100)); }
  throw new Error('no start');
};
let cookie = '';
const req = (p, d, h = {}) => fetch(B + p, { redirect: 'manual', headers: { cookie, ...(d ? { 'Content-Type': 'application/json' } : {}), ...h }, ...(d ? { method: 'POST', body: JSON.stringify(d) } : {}) });
const j = async (p, d) => { const r = await req(p, d); return { s: r.status, ...(await r.json()) }; };
const wait = async () => { for (;;) { const s = await j('/api/status'); if (!s.running) return s.runs[0]; await new Promise(r => setTimeout(r, 200)); } };
let p = await start({ ADMIN_PASSWORD: '', CRUX_API_KEY: '' });
try {
  assert.equal((await j('/api/login', { password: '' })).s, 503); p.kill(); await new Promise(r => p.on('exit', r));
  p = await start({ ADMIN_PASSWORD: 'correct horse', CRUX_API_KEY: KEY });
  assert.equal((await req('/')).status, 302); assert.equal((await req('/api/overview')).status, 401); assert.equal((await req('/reports/1/1/index.html')).status, 302);
  assert.equal((await req('/api/login', { password: 'nope' })).status, 401);
  const l = await req('/api/login', { password: 'correct horse' }); assert.equal(l.status, 200); cookie = l.headers.get('set-cookie').split(';')[0];
  assert.equal((await req('/api/run', {}, { origin: 'https://evil.example' })).status, 403);
  const a = await j('/api/pages', { text: 'url\nshop.example.com\nhttps://shop.example.com/a?x=1&y=2\nhttps://shop.example.com/rare\nhttps://limited.example.org/\nhttps://crash.example.net/x, https://crash.example.net/y\nbad_thing' });
  assert.equal(a.added, 6); assert.deepEqual(a.invalid, ['bad_thing']);
  assert.equal((await j('/api/settings', { formFactors: ['PHONE'], collect: 'ALL', hourUtc: 1, batchSize: 3, keepReports: 2, sitespeed: { plugins: { add: 'x' } } })).s, 400);
  assert.equal((await j('/api/run', {})).s, 200); assert.equal((await j('/api/run', {})).s, 409);
  const r = await wait(); console.log(r);
  if (process.env.SHOW) console.log((await j('/api/log?id=' + r.id)).log);
  assert.equal(r.status, 'done'); assert.equal(r.ok, 5); assert.equal(r.nodata, 1);
  const o = await j('/api/overview?ff=PHONE'); assert.ok(o.pages.filter(x => x.data?.status === 'ok').length === 5); assert.ok(o.domains.every(d => d.data?.status === 'ok'), JSON.stringify(o.domains));
  const hist = await (await req('/api/history?scope=origin&ff=PHONE&target=shop.example.com')).json();
  assert.equal(hist.length, 40, 'past weeks (39 with data) plus the daily point'); assert.ok(hist.every(h => typeof h.cls === 'number')); assert.equal(hist.at(-1).day, '2026-12-28');
  assert.match((await j('/api/log?id=' + r.id)).log, /Past data: 1\d loaded/);
  assert.equal((await req(`/reports/${r.id}/${r.reports[0]}/index.html`)).status, 200);
  assert.equal((await req('/reports/..%2f..%2fcwv.db')).status, 404);
  assert.match(await (await req('/export.csv?ff=DESKTOP')).text(), /page,https:\/\/shop\.example\.com\/,DESKTOP,ok/);
  assert.equal(execSync(`grep -rlF ${KEY} ${dir} || true`).toString(), '', 'the API key must not be written to disk');
  await j('/api/run', {}); const again = await wait(); assert.equal(again.status, 'done'); assert.doesNotMatch((await j('/api/log?id=' + again.id)).log, /Past data/, 'history is not fetched again the same week');
  p.kill(); await new Promise(r => p.on('exit', r));
  p = await start({ ADMIN_PASSWORD: 'correct horse', CRUX_API_KEY: 'wrong-key' });
  assert.equal((await j('/api/overview?ff=PHONE')).pages.length, 6);
  await j('/api/run', {}); const w = await wait(); assert.equal(w.status, 'failed');
  assert.match((await j('/api/log?id=' + w.id)).log, /API key not valid/);
  assert.equal((await j('/api/overview?ff=PHONE')).pages.filter(x => x.data?.status === 'ok').length, 5);
  console.log('PASS');
} finally { p.kill(); }
