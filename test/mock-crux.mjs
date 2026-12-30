// Test only: answers chromeuxreport.googleapis.com requests locally.
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync, readFileSync, existsSync } from 'node:fs';
const real = https.request;
const D = (p, a, b) => ({ histogram: [{ start: 0, density: a }, { density: b }, { density: 1 - a - b }], percentiles: { p75: p } });
https.request = (opts, cb) => {
  if (opts.host !== 'chromeuxreport.googleapis.com') return real(opts, cb);
  const req = new EventEmitter(); let sent = '';
  req.write = d => { sent += d; };
  req.end = () => setTimeout(() => {
    const q = JSON.parse(sent), t = q.url || q.origin, f = process.env.MOCK_LOG;
    const before = existsSync(f) ? readFileSync(f, 'utf8') : '';
    appendFileSync(f, sent + '\n'); if (process.env.MOCK_TIMES) appendFileSync(process.env.MOCK_TIMES, Date.now() + '\n');
    let code = 200, out;
    const seed = [...(t + (q.formFactor || ''))].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 997, 7) / 997;
    if (opts.path.endsWith('key=wrong-key')) { code = 400; out = { error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } }; }
    else if (t.includes('rare')) { code = 404; out = { error: { code: 404, message: 'chrome ux report data not found' } }; }
    else if (t.includes('limited') && !before.includes(sent)) { code = 429; out = { error: { code: 429, message: 'Quota exceeded' } }; }
    else if (t.includes('crash') && before.split('crash').length < 3) { code = 503; out = {}; }
    else out = { record: { key: q, collectionPeriod: { firstDate: { year: 2026, month: 12, day: 1 }, lastDate: { year: 2026, month: 12, day: 28 } }, metrics: {
      largest_contentful_paint: D(Math.round(1400 + seed * 3200), 0.7, 0.2), interaction_to_next_paint: D(Math.round(90 + seed * 300), 0.8, 0.15), cumulative_layout_shift: D((seed * 0.3).toFixed(2), 0.75, 0.15),
      first_contentful_paint: D(Math.round(900 + seed * 2000), 0.7, 0.2), experimental_time_to_first_byte: D(Math.round(300 + seed * 1500), 0.6, 0.3) } } };
    const res = new EventEmitter(); res.statusCode = code; res.statusMessage = ''; cb(res);
    if (code < 499) { res.emit('data', Buffer.from(JSON.stringify(out))); res.emit('end'); }
  }, 20);
  return req;
};
syncBuiltinESMExports();

// The History API is called with fetch. Weekly points with a gap and a missing value.
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, o) => {
  if (!String(u).includes('queryHistoryRecord')) return realFetch(u, o);
  const q = JSON.parse(o.body), t = q.url || q.origin, reply = (c, b) => new Response(JSON.stringify(b), { status: c });
  if (String(u).includes('wrong-key')) return reply(400, { error: { code: 400, message: 'API key not valid.' } });
  if (t.includes('rare')) return reply(404, { error: { code: 404, message: 'chrome ux report data not found' } });
  const n = q.collectionPeriodCount, seed = [...(t + q.formFactor)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 997, 7) / 997;
  const days = Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 11, 26) - (n - 1 - i) * 7 * 864e5));
  const wave = (b, a, i) => b * (1 + a * Math.sin(i / 5 + seed * 6) + (i > 28 ? -.12 : 0));
  const S = (b, str) => ({ percentilesTimeseries: { p75s: days.map((_, i) => i === 3 ? null : str ? wave(b, .2, i).toFixed(2) : Math.round(wave(b, .15, i))) }, histogramTimeseries: [.7, .2, .1].map(d => ({ start: 0, densities: days.map((_, i) => i === 3 ? 'NaN' : d) })) });
  const f = q.formFactor === 'DESKTOP' ? .7 : 1, date = d => ({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() });
  return reply(200, { record: { key: q, collectionPeriods: days.map(d => ({ firstDate: date(new Date(d - 27 * 864e5)), lastDate: date(d) })), metrics: {
    largest_contentful_paint: S((1500 + seed * 2600) * f), interaction_to_next_paint: S((100 + seed * 260) * f), cumulative_layout_shift: S(.03 + seed * .2, true), first_contentful_paint: S((1000 + seed * 1500) * f), experimental_time_to_first_byte: S((400 + seed * 1100) * f) } } });
};
