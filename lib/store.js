import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
export const REPORTS_DIR = path.join(DATA_DIR, 'reports');
mkdirSync(REPORTS_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'cwv.db'));
// DELETE journal keeps everything in one file, so file-level backups are simpler.
db.exec(`
PRAGMA journal_mode = DELETE;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS pages (
  id INTEGER PRIMARY KEY, url TEXT NOT NULL UNIQUE, host TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY, trigger TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
  total INTEGER DEFAULT 0, done INTEGER DEFAULT 0, ok INTEGER DEFAULT 0, nodata INTEGER DEFAULT 0, failed INTEGER DEFAULT 0,
  reports TEXT DEFAULT '[]', log TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS results (
  scope TEXT NOT NULL, target TEXT NOT NULL, ff TEXT NOT NULL, day TEXT NOT NULL, status TEXT NOT NULL,
  lcp REAL, inp REAL, cls REAL, fcp REAL, ttfb REAL, dist TEXT, error TEXT, run_id INTEGER, collected_at TEXT NOT NULL,
  PRIMARY KEY (scope, target, ff, day));
CREATE TABLE IF NOT EXISTS history_sync (scope TEXT, target TEXT, ff TEXT, synced_at TEXT NOT NULL, PRIMARY KEY (scope, target, ff));
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
UPDATE runs SET status = 'interrupted', finished_at = started_at WHERE status = 'running';
`);

export const FORM_FACTORS = ['PHONE', 'DESKTOP', 'TABLET', 'ALL'];
export const DEFAULTS = {
  formFactors: ['PHONE', 'DESKTOP'],
  collect: 'ALL',
  scheduleEnabled: true,
  hourUtc: 6,
  batchSize: 40,
  keepReports: 7,
  sitespeed: {}
};
// Extra sitespeed.io options that may be set from the Config screen. Options that
// load code, start browsers or move the output are left out on purpose.
export const ALLOWED_SITESPEED = ['graphite', 'opensearch', 'slack', 'webhook', 's3', 'gcs', 'budget', 'resultBaseURL', 'slug', 'name', 'utc', 'verbose'];

export function getSettings() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'config'").get();
  return { ...DEFAULTS, ...(row ? JSON.parse(row.value) : {}) };
}

export function saveSettings(input) {
  const bad = m => { throw Object.assign(new Error(m), { status: 400 }); };
  const int = (v, lo, hi, name) => {
    if (!Number.isInteger(v) || v < lo || v > hi) bad(`${name} must be a whole number from ${lo} to ${hi}.`);
    return v;
  };
  const ffs = [...new Set(Array.isArray(input.formFactors) ? input.formFactors : [])];
  if (!ffs.length || ffs.some(f => !FORM_FACTORS.includes(f))) bad('Choose at least one device type.');
  if (!['ALL', 'URL', 'ORIGIN'].includes(input.collect)) bad('Choose what to collect.');
  const extra = input.sitespeed ?? {};
  if (typeof extra !== 'object' || Array.isArray(extra) || extra === null) bad('The sitespeed.io options must be a JSON object.');
  const unknown = Object.keys(extra).filter(k => !ALLOWED_SITESPEED.includes(k));
  if (unknown.length) bad(`Not supported here: ${unknown.join(', ')}. You can use: ${ALLOWED_SITESPEED.join(', ')}.`);
  const s = {
    formFactors: ffs,
    collect: input.collect,
    scheduleEnabled: Boolean(input.scheduleEnabled),
    hourUtc: int(input.hourUtc, 0, 23, 'The hour'),
    batchSize: int(input.batchSize, 1, 500, 'Pages per report'),
    keepReports: int(input.keepReports, 1, 60, 'Reports to keep'),
    sitespeed: extra
  };
  db.prepare("INSERT INTO settings VALUES ('config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(s));
  return s;
}

// Accepts one URL or domain per line, or separated by commas, tabs or spaces.
export function parseTargets(text) {
  const urls = new Set();
  const invalid = [];
  for (const raw of String(text).split(/[\s,;]+/)) {
    const t = raw.replace(/^["'<]+|["'>]+$/g, '');
    if (!t) continue;
    if (/^(urls?|domains?|pages?|address)$/i.test(t)) continue; // CSV header
    try {
      const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
      if (!/^https?:$/.test(u.protocol) || !/^[^.]+(\.[^.]+)+$/.test(u.hostname) || /^[\d.]+$/.test(u.hostname) || u.username || u.password || u.port) throw 0;
      u.hash = '';
      urls.add(u.href);
    } catch { invalid.push(t.slice(0, 200)); }
  }
  return { urls: [...urls], invalid };
}

export function addPages(text, max) {
  const { urls, invalid } = parseTargets(text);
  const have = db.prepare('SELECT COUNT(*) n FROM pages').get().n;
  const ins = db.prepare('INSERT OR IGNORE INTO pages (url, host, created_at) VALUES (?, ?, ?)');
  const exists = db.prepare('SELECT 1 FROM pages WHERE url = ?');
  const now = new Date().toISOString();
  let added = 0, duplicate = 0, overLimit = 0;
  db.exec('BEGIN');
  try {
    for (const u of urls) {
      if (exists.get(u)) { duplicate++; continue; }
      if (have + added >= max) { overLimit++; continue; }
      ins.run(u, new URL(u).hostname, now);
      added++;
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { added, duplicate, overLimit, invalid };
}

export function deletePages(ids) {
  const get = db.prepare('SELECT url, host FROM pages WHERE id = ?');
  const del = db.prepare('DELETE FROM pages WHERE id = ?');
  const delRes = db.prepare("DELETE FROM results WHERE scope = 'url' AND target = ?");
  const delSync = db.prepare("DELETE FROM history_sync WHERE scope = 'url' AND target = ?");
  let n = 0;
  db.exec('BEGIN');
  try {
    for (const id of ids) {
      const p = get.get(id);
      if (!p) continue;
      del.run(id); delRes.run(p.url); delSync.run(p.url); n++;
    }
    for (const t of ['results', 'history_sync']) db.exec(`DELETE FROM ${t} WHERE scope = 'origin' AND target NOT IN (SELECT host FROM pages)`);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return n;
}

export function saveResult(r, runId) {
  const now = new Date().toISOString();
  const day = r.status === 'ok' && r.periodEnd ? r.periodEnd : now.slice(0, 10);
  const dist = r.status === 'ok' ? JSON.stringify({ lcp: r.lcpDist, inp: r.inpDist, cls: r.clsDist, fcp: r.fcpDist, ttfb: r.ttfbDist }) : null;
  const v = x => (Number.isFinite(x) ? x : null);
  db.prepare(`INSERT INTO results VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(scope, target, ff, day) DO UPDATE SET status=excluded.status, lcp=excluded.lcp, inp=excluded.inp, cls=excluded.cls,
    fcp=excluded.fcp, ttfb=excluded.ttfb, dist=excluded.dist, error=excluded.error, run_id=excluded.run_id, collected_at=excluded.collected_at
    WHERE excluded.status != 'error' OR results.status = 'error'`)
    .run(r.scope, r.target, r.formFactor, day, r.status, v(r.lcp), v(r.inp), v(r.cls), v(r.fcp), v(r.ttfb), dist, r.error ?? null, runId, now);
}

export function overview(ff) {
  // Newest answer per target; a passing error never hides older real data.
  const rows = db.prepare(`SELECT * FROM (SELECT r.*, ROW_NUMBER() OVER (
      PARTITION BY scope, target ORDER BY (status = 'error'), collected_at DESC) rn FROM results r WHERE ff = ?) WHERE rn = 1`).all(ff);
  const by = new Map(rows.map(r => [`${r.scope}|${r.target}`, r]));
  const pick = r => r && { status: r.status, lcp: r.lcp, inp: r.inp, cls: r.cls, fcp: r.fcp, ttfb: r.ttfb, day: r.day, error: r.error, at: r.collected_at };
  const pages = db.prepare('SELECT id, url, host FROM pages ORDER BY host, url').all().map(p => ({ ...p, data: pick(by.get(`url|${p.url}`)) ?? null }));
  const domains = [...new Set(pages.map(p => p.host))].map(host => ({ host, data: pick(by.get(`origin|${host}`)) ?? null }));
  return { pages, domains };
}

export function history(scope, target, ff) {
  return db.prepare("SELECT day, lcp, inp, cls, fcp, ttfb, dist FROM results WHERE scope=? AND target=? AND ff=? AND status='ok' ORDER BY day").all(scope, target, ff)
    .map(r => ({ ...r, dist: r.dist ? JSON.parse(r.dist) : null }));
}
