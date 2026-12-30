// Fills the graphs with past data. sitespeed.io asks Google for today's figures only,
// so this asks the CrUX History API for up to 40 earlier weeks per page and domain.
import { db } from './store.js';

const GAP = Number(process.env.CRUX_GAP_MS || 440); // shares the 150 a minute limit
const WEEKS = 40;
const REFRESH_DAYS = 8;
const METRICS = {
  lcp: 'largest_contentful_paint', inp: 'interaction_to_next_paint', cls: 'cumulative_layout_shift',
  fcp: 'first_contentful_paint', ttfb: 'experimental_time_to_first_byte'
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const num = v => { const n = v === null || v === undefined ? NaN : Number(v); return Number.isFinite(n) ? n : null; };
const iso = d => [d.year, String(d.month).padStart(2, '0'), String(d.day).padStart(2, '0')].join('-');

export function parseHistory(record) {
  return record.collectionPeriods.map((p, i) => {
    const row = { day: iso(p.lastDate), dist: {} };
    for (const [k, name] of Object.entries(METRICS)) {
      const m = record.metrics[name];
      row[k] = num(m?.percentilesTimeseries?.p75s?.[i]);
      const d = m?.histogramTimeseries?.map(b => num(b.densities?.[i]));
      if (d?.length === 3 && d.every(x => x !== null)) row.dist[k] = d;
    }
    return row;
  }).filter(r => Object.keys(METRICS).some(k => r[k] !== null));
}

async function ask(scope, address, ff) {
  const res = await fetch(`https://chromeuxreport.googleapis.com/v1/records:queryHistoryRecord?key=${encodeURIComponent(process.env.CRUX_API_KEY)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({ [scope]: address, ...(ff === 'ALL' ? {} : { formFactor: ff }), metrics: Object.values(METRICS), collectionPeriodCount: WEEKS })
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

export async function loadHistory(pages, cfg, { onProgress, log, retryWait }) {
  const jobs = [];
  const synced = db.prepare('SELECT synced_at FROM history_sync WHERE scope=? AND target=? AND ff=?');
  const old = new Date(Date.now() - REFRESH_DAYS * 864e5).toISOString();
  const want = (scope, target, address) => {
    for (const ff of cfg.formFactors) if (!((synced.get(scope, target, ff)?.synced_at ?? '') > old)) jobs.push({ scope, target, address, ff });
  };
  if (cfg.collect !== 'URL') for (const host of new Set(pages.map(p => p.host))) want('origin', host, new URL(pages.find(p => p.host === host).url).origin);
  if (cfg.collect !== 'ORIGIN') for (const p of pages) want('url', p.url, p.url);
  if (!jobs.length) return;

  const save = db.prepare(`INSERT INTO results (scope, target, ff, day, status, lcp, inp, cls, fcp, ttfb, dist, collected_at)
    VALUES (?,?,?,?,'ok',?,?,?,?,?,?,?) ON CONFLICT(scope, target, ff, day) DO UPDATE SET status='ok', lcp=excluded.lcp, inp=excluded.inp,
    cls=excluded.cls, fcp=excluded.fcp, ttfb=excluded.ttfb, dist=excluded.dist, error=NULL, collected_at=excluded.collected_at WHERE results.status != 'ok'`);
  const mark = db.prepare('INSERT INTO history_sync VALUES (?,?,?,?) ON CONFLICT(scope, target, ff) DO UPDATE SET synced_at = excluded.synced_at');
  let done = 0, loaded = 0, none = 0, failed = 0, waits = 0;
  for (let i = 0; i < jobs.length; i++) {
    const { scope, target, address, ff } = jobs[i];
    onProgress(done, jobs.length);
    const started = Date.now();
    let r;
    try { r = await ask(scope, address, ff); } catch { r = { status: 0, body: {} }; }
    if (r.status === 429 && waits < 3) { waits++; i--; await sleep(retryWait); continue; }
    if ([400, 401, 403].includes(r.status)) { log(`Past data stopped. Google said: ${r.body.error?.message ?? r.status}`); return; }
    if (r.status === 200 && r.body.record) {
      const rows = parseHistory(r.body.record);
      db.exec('BEGIN');
      try {
        for (const h of rows) save.run(scope, target, ff, h.day, h.lcp, h.inp, h.cls, h.fcp, h.ttfb, JSON.stringify(h.dist), `${h.day}T00:00:00.000Z`);
        mark.run(scope, target, ff, new Date().toISOString());
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      loaded++;
    } else if (r.status === 404) { mark.run(scope, target, ff, new Date().toISOString()); none++; } else failed++;
    done++;
    await sleep(Math.max(0, GAP - (Date.now() - started)));
  }
  log(`Past data: ${loaded} loaded, ${none} with none at Google${failed ? `, ${failed} to try again next time` : ''}.`);
}
