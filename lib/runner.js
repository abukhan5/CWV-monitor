import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadHistory } from './history.js';
import { db, DATA_DIR, REPORTS_DIR, getSettings, saveResult } from './store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITESPEED = path.join(here, '..', 'node_modules', 'sitespeed.io');
const BIN = path.join(SITESPEED, 'bin', 'sitespeed.js');
export const SITESPEED_VERSION = JSON.parse(readFileSync(path.join(SITESPEED, 'package.json'))).version;

const RETRY_WAIT = Number(process.env.RETRY_WAIT_MS || 65_000); // the CrUX quota is per minute
let current = null;
let phase = '';
export const isRunning = () => current !== null;
export const runPhase = () => phase;

const redact = s => {
  const key = process.env.CRUX_API_KEY;
  return key ? s.replaceAll(key, '[key]') : s;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

function sitespeed(urls, dir, cfg, extraArgs = []) {
  const work = path.join(DATA_DIR, 'work');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const list = path.join(work, 'urls.txt');
  const conf = path.join(work, 'config.json');
  const out = path.join(work, 'results.jsonl');
  writeFileSync(list, urls.join('\n'));
  writeFileSync(conf, JSON.stringify({ ...cfg.sitespeed, crux: { formFactor: cfg.formFactors, collect: cfg.collect } }), { mode: 0o600 });
  const args = ['--max-old-space-size=224', '--import', pathToFileURL(path.join(here, 'pace.mjs')).href, BIN, '--config', conf, '--plugins.remove', 'browsertime',
    '--plugins.add', path.join(here, 'collector-plugin.js'), '--outputFolder', dir, ...extraArgs, list];
  // The child gets the CrUX key but not the admin password.
  const { ADMIN_PASSWORD, CRUX_API_KEY, ...env } = process.env;
  return new Promise(resolve => {
    const child = spawn(process.execPath, args, {
      cwd: work, env: { ...env, SITESPEED_IO_CRUX__KEY: CRUX_API_KEY, CWV_COLLECT_FILE: out }, stdio: ['ignore', 'pipe', 'pipe']
    });
    let log = '';
    const grab = d => { log = (log + d).slice(-20_000); };
    child.stdout.on('data', grab);
    child.stderr.on('data', grab);
    const timer = setTimeout(() => child.kill('SIGKILL'), 120_000 + urls.length * cfg.formFactors.length * 6000);
    const end = code => {
      clearTimeout(timer);
      const rows = existsSync(out) ? readFileSync(out, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
      rmSync(work, { recursive: true, force: true });
      resolve({ code, rows, log: redact(log) });
    };
    child.on('error', e => { log += e.message; end(-1); });
    child.on('close', end);
  });
}

function prune(keep) {
  for (const r of db.prepare("SELECT id FROM runs WHERE reports != '[]' ORDER BY id DESC LIMIT -1 OFFSET ?").all(keep)) {
    rmSync(path.join(REPORTS_DIR, String(r.id)), { recursive: true, force: true });
    db.prepare("UPDATE runs SET reports = '[]' WHERE id = ?").run(r.id);
  }
  db.exec('DELETE FROM runs WHERE id NOT IN (SELECT id FROM runs ORDER BY id DESC LIMIT 200)');
}

export function startRun(trigger, pageIds) {
  const fail = m => { throw Object.assign(new Error(m), { status: 409 }); };
  if (current) fail('A check is already running.');
  if (!process.env.CRUX_API_KEY) fail('CRUX_API_KEY is not set. Add it to the environment variables and redeploy.');
  let pages = db.prepare('SELECT id, url, host FROM pages ORDER BY host, url').all();
  if (pageIds) { const want = new Set(pageIds); pages = pages.filter(p => want.has(p.id)); }
  if (!pages.length) fail('Add at least one page first.');
  const id = Number(db.prepare("INSERT INTO runs (trigger, status, started_at, total) VALUES (?, 'running', ?, ?)")
    .run(trigger, new Date().toISOString(), pages.length).lastInsertRowid);
  current = execute(id, pages).catch(e => {
    console.error(e);
    db.prepare("UPDATE runs SET status='failed', finished_at=?, log = log || ? WHERE id=?").run(new Date().toISOString(), redact(`\n${e.message}`), id);
  }).finally(() => { current = null; phase = ''; });
  return id;
}

async function execute(id, pages) {
  const cfg = getSettings();
  const reports = [];
  const state = new Map(); // page url -> ok | nodata | error
  let log = '';
  const save = () => {
    const c = { ok: 0, nodata: 0, error: 0 };
    for (const v of state.values()) c[v]++;
    db.prepare('UPDATE runs SET done=?, ok=?, nodata=?, failed=?, reports=?, log=? WHERE id=?')
      .run(state.size, c.ok, c.nodata, c.error, JSON.stringify(reports), log.slice(-60_000), id);
    return c;
  };

  const batch = async (urls, dirName) => {
    const res = await sitespeed(urls, path.join(REPORTS_DIR, String(id), dirName), cfg);
    log += res.log + '\n';
    const seen = new Map();
    const hosts = new Map();
    let fatal = null;
    for (const r of res.rows) {
      const key = r.scope === 'url' ? r.target : null;
      saveResult(r, id);
      if (r.status === 'error' && [400, 401, 403].includes(r.code)) fatal = r.error;
      const m = key ? seen : hosts;
      const k = key ?? r.target;
      const prev = m.get(k) ?? [];
      prev.push(r.status);
      m.set(k, prev);
    }
    const judge = a => (!a ? 'error' : a.includes('error') ? 'error' : a.includes('ok') ? 'ok' : 'nodata');
    const retry = [];
    for (const u of urls) {
      const s = judge(cfg.collect === 'ORIGIN' ? hosts.get(new URL(u).hostname) : seen.get(u));
      const hostBad = cfg.collect === 'ALL' && judge(hosts.get(new URL(u).hostname)) === 'error';
      state.set(u, s);
      if (s === 'error' || (hostBad && !retry.some(x => new URL(x).hostname === new URL(u).hostname))) retry.push(u);
    }
    if (existsSync(path.join(REPORTS_DIR, String(id), dirName, 'index.html'))) reports.push(dirName);
    save();
    return { retry, fatal };
  };

  let fatal = null;
  let retry = [];
  for (let i = 0, n = 1; i < pages.length && !fatal; i += cfg.batchSize, n++) {
    const r = await batch(pages.slice(i, i + cfg.batchSize).map(p => p.url), String(n));
    fatal = r.fatal;
    retry.push(...r.retry);
  }
  for (let attempt = 1; attempt <= 2 && retry.length && !fatal; attempt++) {
    log += `Trying ${retry.length} page(s) again, attempt ${attempt}\n`;
    save();
    await sleep(RETRY_WAIT);
    const again = retry;
    retry = [];
    for (let i = 0, n = 1; i < again.length && !fatal; i += cfg.batchSize, n++) {
      const r = await batch(again.slice(i, i + cfg.batchSize), `retry${attempt}-${n}`);
      fatal = r.fatal;
      retry.push(...r.retry);
    }
  }
  if (fatal) log += `\nGoogle refused the request, so the check stopped: ${redact(fatal)}\n`;
  if (!fatal) {
    try {
      await loadHistory(pages, cfg, { retryWait: RETRY_WAIT, log: m => { log += redact(m) + '\n'; }, onProgress: (d, n) => { phase = `Loading past data for the graphs: ${d} of ${n} done.`; } });
    } catch (e) { log += `Past data could not be loaded: ${redact(e.message)}\n`; }
  }
  const c = save();
  const status = fatal || (c.error && !c.ok && !c.nodata) ? 'failed' : c.error ? 'partial' : 'done';
  db.prepare('UPDATE runs SET status=?, finished_at=? WHERE id=?').run(status, new Date().toISOString(), id);
  prune(cfg.keepReports);
}

// Once a day at the chosen hour. If the container was down then, it catches up.
export function tick(now = new Date()) {
  const cfg = getSettings();
  if (current || !cfg.scheduleEnabled || !process.env.CRUX_API_KEY) return;
  const due = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), cfg.hourUtc));
  if (due > now) due.setUTCDate(due.getUTCDate() - 1);
  const last = db.prepare("SELECT started_at FROM runs WHERE trigger='schedule' ORDER BY id DESC LIMIT 1").get();
  const oldest = db.prepare('SELECT MIN(created_at) t FROM pages').get().t;
  if (!oldest || new Date(oldest) > due) return; // first pages were added after the last slot
  if (!last || new Date(last.started_at) < due) startRun('schedule');
}
