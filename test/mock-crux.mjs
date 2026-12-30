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
