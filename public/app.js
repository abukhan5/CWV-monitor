const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter(k => k !== null && k !== undefined)); return n; };
const FF = { PHONE: 'Phone', DESKTOP: 'Desktop', TABLET: 'Tablet', ALL: 'All devices' };
const M = {
  lcp: { name: 'Largest Contentful Paint (LCP)', t: [2500, 4000] }, inp: { name: 'Interaction to Next Paint (INP)', t: [200, 500] },
  cls: { name: 'Cumulative Layout Shift (CLS)', t: [0.1, 0.25] }, fcp: { name: 'First Contentful Paint (FCP)', t: [1800, 3000] },
  ttfb: { name: 'Time to First Byte (TTFB)', t: [800, 1800] }
};
const LABEL = { good: 'Good', ni: 'Needs improvement', poor: 'Poor' };
const LIMIT = 500;
let status, view = { pages: [], domains: [] }, sel = new Set(), wasRunning = false;

async function call(path, data) {
  const r = await fetch(path, data ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : undefined);
  if (r.status === 401) { location.href = '/login.html'; throw new Error('Signed out'); }
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
}
const say = (id, text, bad) => { $(id).textContent = text; $(id).classList.toggle('err', !!bad); };
const grade = (k, v) => v === null || v === undefined ? null : v <= M[k].t[0] ? 'good' : v <= M[k].t[1] ? 'ni' : 'poor';
const fmt = (k, v) => v === null || v === undefined ? '–' : k === 'cls' ? v.toFixed(2) : k === 'inp' || v < 1000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(2)} s`;
// Google's rule: all three must be good. INP may be missing on pages with few interactions.
function verdict(d) {
  if (!d) return 'new';
  if (d.status !== 'ok') return d.status;
  if (d.lcp === null || d.cls === null) return 'nodata';
  const g = ['lcp', 'inp', 'cls'].map(k => grade(k, d[k])).filter(Boolean);
  return g.includes('poor') ? 'poor' : g.includes('ni') ? 'ni' : 'good';
}
const VERDICT = { good: 'Passing', ni: 'Needs improvement', poor: 'Poor', nodata: 'No data', error: 'Failed', new: 'Not checked yet' };
const mark = (g, text) => el('span', { className: `s ${g in LABEL ? g : 'none'}` }, g in LABEL ? el('i', { ariaHidden: 'true' }) : null, text);
const metric = (k, d) => {
  const v = d?.status === 'ok' ? d[k] : null, g = grade(k, v);
  const td = el('td', { className: 'n' }, g ? mark(g, fmt(k, v)) : fmt(k, v));
  if (g) td.title = LABEL[g];
  return td;
};
const date = s => new Date(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

function show(tab) {
  for (const s of ['results', 'pages', 'config', 'runs']) $(s).hidden = s !== tab;
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-selected', b.dataset.t === tab));
  if (tab === 'config') fillConfig();
  history.replaceState(null, '', '#' + tab);
}
document.querySelectorAll('nav button').forEach(b => b.onclick = () => { closeDetail(); show(b.dataset.t); });

async function loadStatus() {
  status = await call('/api/status');
  const r = status.runs[0];
  $('run').disabled = status.running || !status.keySet;
  $('run').textContent = status.running ? 'Checking…' : 'Check now';
  const b = $('banner');
  b.hidden = false;
  if (!status.keySet) b.textContent = 'No CrUX API key yet. Add an environment variable named CRUX_API_KEY in your hosting panel and redeploy.';
  else if (status.running) b.textContent = `Checking ${r.total} ${r.total === 1 ? 'page' : 'pages'}: ${r.done} done. Expect about a second per page. Google's per-minute limit can add a pause.`;
  else if (r?.status === 'failed') b.textContent = 'The last check failed. Open Checks and choose Show log to see why.';
  else b.hidden = true;
  drawRuns();
  if (wasRunning && !status.running) await loadView();
  wasRunning = status.running;
}
async function loadView() {
  view = await call('/api/overview?ff=' + $('ff').value);
  $('csv').href = '/export.csv?ff=' + $('ff').value;
  const keep = $('dom').value;
  $('dom').replaceChildren(new Option('All domains', ''), ...view.domains.map(d => new Option(d.host, d.host)));
  $('dom').value = view.domains.some(d => d.host === keep) ? keep : '';
  drawResults(); drawPages();
}

function drawResults() {
  const count = {};
  for (const p of view.pages) { const v = verdict(p.data); count[v] = (count[v] || 0) + 1; }
  $('tally').replaceChildren(...[['Pages', view.pages.length], ['Passing', count.good], ['Needs improvement', count.ni], ['Poor', count.poor], ['No data', count.nodata]]
    .map(([l, n]) => el('div', {}, el('b', {}, String(n || 0)), l)));
  const [dom, st, q] = [$('dom').value, $('st').value, $('q').value.toLowerCase()];
  const rows = [];
  let shown = 0, matched = 0;
  const line = (scope, target, d, cls) => {
    const b = el('button', { type: 'button' }, target);
    b.onclick = () => openDetail(scope, target);
    const v = verdict(d);
    return el('tr', { className: cls }, el('td', { className: 'u' }, b, scope === 'origin' ? el('span', { className: 'muted' }, ' whole domain') : null), el('td', {}, mark(v, VERDICT[v])),
      ...Object.keys(M).map(k => metric(k, d)), el('td', { className: 's' }, d?.status === 'ok' ? date(d.day) : '–'));
  };
  for (const d of view.domains) {
    if (dom && d.host !== dom) continue;
    const ps = view.pages.filter(p => p.host === d.host && (!st || verdict(p.data) === st) && p.url.toLowerCase().includes(q));
    matched += ps.length;
    if (!ps.length || shown >= LIMIT) continue;
    rows.push(line('origin', d.host, d.data, 'dom'));
    for (const p of ps.slice(0, LIMIT - shown)) { rows.push(line('url', p.url, p.data, '')); shown++; }
  }
  if (!rows.length) rows.push(el('tr', {}, el('td', { colSpan: 8 }, view.pages.length ? 'Nothing matches these filters.' : 'No pages yet. Add some under Domains and URLs.')));
  $('rows').replaceChildren(...rows);
  $('more').textContent = matched > shown ? `Showing ${shown} of ${matched}. Narrow the filters or download the CSV to see the rest.` : '';
}

// One small line chart per metric.
function chart(k, h) {
  const pts = h.filter(r => r[k] !== null), box = el('div', { className: 'panel chart', style: 'margin:0' }), last = pts.at(-1);
  box.append(el('h2', {}, M[k].name));
  if (!last) { box.append(el('p', { className: 'muted' }, 'Google has no data for this metric.')); return box; }
  const g = grade(k, last[k]);
  box.append(el('p', {}, mark(g, `${fmt(k, last[k])}, ${LABEL[g].toLowerCase()}`)));
  const W = 340, H = 150, L = 46, R = 12, T = 10, B = 22, NS = 'http://www.w3.org/2000/svg';
  const s = (t, a, txt) => { const n = document.createElementNS(NS, t); for (const [x, y] of Object.entries(a)) n.setAttribute(x, y); if (txt) n.textContent = txt; return n; };
  const max = Math.max(M[k].t[0] * 1.25, ...pts.map(p => p[k] * 1.12));
  const t0 = Date.parse(pts[0].day), span = Math.max(Date.parse(last.day) - t0, 1);
  const x = p => pts.length === 1 ? (L + W - R) / 2 : L + (Date.parse(p.day) - t0) / span * (W - L - R), y = v => T + (1 - v / max) * (H - T - B);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${M[k].name} over time, latest ${fmt(k, last[k])}` });
  svg.append(s('line', { x1: L, x2: W - R, y1: y(0), y2: y(0), stroke: 'var(--axis)' }), s('text', { x: L - 6, y: y(0) + 4, 'text-anchor': 'end' }, '0'));
  M[k].t.forEach((t, i) => { if (t < max) svg.append(s('line', { x1: L, x2: W - R, y1: y(t), y2: y(t), stroke: 'var(--line)' }), s('text', { x: L - 6, y: y(t) + 4, 'text-anchor': 'end' }, fmt(k, t).replace('.00', '').replace(/(\.\d)0 s/, '$1 s'))); });
  if (pts.length > 1) svg.append(s('path', { d: 'M' + pts.map(p => `${x(p)},${y(p[k])}`).join('L'), fill: 'none', stroke: 'var(--series)', 'stroke-width': 2, 'stroke-linejoin': 'round' }));
  const cross = s('line', { y1: T, y2: y(0), stroke: 'var(--axis)', visibility: 'hidden' });
  const dot = s('circle', { r: 4.5, fill: 'var(--series)', stroke: 'var(--surface)', 'stroke-width': 2, cx: x(last), cy: y(last[k]) });
  svg.append(cross, dot, s('text', { x: pts.length === 1 ? x(last) : L, y: H - 5, 'text-anchor': pts.length === 1 ? 'middle' : 'start' }, date(pts[0].day)));
  if (pts.length > 1) svg.append(s('text', { x: W - R, y: H - 5, 'text-anchor': 'end' }, date(last.day)));
  const tip = el('div', { className: 'tip', hidden: true });
  svg.onpointermove = e => {
    const r = svg.getBoundingClientRect(), o = box.getBoundingClientRect(), px = (e.clientX - r.left) / r.width * W;
    const p = pts.reduce((a, b) => Math.abs(x(b) - px) < Math.abs(x(a) - px) ? b : a);
    for (const a of ['x1', 'x2']) cross.setAttribute(a, x(p));
    cross.setAttribute('visibility', 'visible'); dot.setAttribute('cx', x(p)); dot.setAttribute('cy', y(p[k]));
    tip.hidden = false; tip.textContent = `${date(p.day)}: ${fmt(k, p[k])}`;
    tip.style.left = Math.min(Math.max(x(p) / W * r.width + r.left - o.left, 80), box.clientWidth - 80) + 'px'; tip.style.top = y(p[k]) / H * r.height + r.top - o.top - 10 + 'px';
  };
  svg.onpointerleave = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); dot.setAttribute('cx', x(last)); dot.setAttribute('cy', y(last[k])); };
  box.append(svg, tip);
  const d = last.dist?.[k];
  if (d) {
    const pc = d.map(v => Math.round(v * 100));
    box.append(el('div', { className: 'dist', ariaHidden: 'true' }, ...d.map(v => el('span', { style: `flex:${v || 0.001}` }))), el('span', { className: 'muted' }, `${pc[0]}% good, ${pc[1]}% needs improvement, ${pc[2]}% poor`));
  }
  return box;
}
async function openDetail(scope, target) {
  const h = await call(`/api/history?scope=${scope}&ff=${$('ff').value}&target=${encodeURIComponent(target)}`);
  $('list').hidden = true; $('detail').hidden = false;
  $('dt').textContent = target;
  $('ds').textContent = `${scope === 'origin' ? 'Whole domain. ' : ''}${FF[$('ff').value]}. ${h.length ? '' : 'Google publishes this data only for pages and domains with enough Chrome visitors.'}`;
  $('charts').replaceChildren(...(h.length ? Object.keys(M).map(k => chart(k, h)) : []));
  $('ht').replaceChildren(...h.toReversed().map(r => el('tr', {}, el('td', {}, date(r.day)), ...Object.keys(M).map(k => el('td', { className: 'n' }, fmt(k, r[k]))))));
  scrollTo(0, 0);
}
function closeDetail() { $('detail').hidden = true; $('list').hidden = false; }

function shownPages() { const q = $('pq').value.toLowerCase(); return view.pages.filter(p => p.url.toLowerCase().includes(q)); }
function drawPages() {
  const all = shownPages(), ids = new Set(view.pages.map(p => p.id));
  sel = new Set([...sel].filter(i => ids.has(i)));
  $('pc').textContent = `${view.pages.length} ${view.pages.length === 1 ? 'page' : 'pages'} on ${view.domains.length} ${view.domains.length === 1 ? 'domain' : 'domains'}`;
  $('prow').replaceChildren(...(all.length ? all.slice(0, LIMIT).map(p => {
    const c = el('input', { type: 'checkbox', checked: sel.has(p.id), ariaLabel: 'Select ' + p.url });
    c.onchange = () => { c.checked ? sel.add(p.id) : sel.delete(p.id); buttons(); };
    return el('tr', {}, el('td', {}, c), el('td', { className: 'u' }, p.url), el('td', {}, p.host));
  }) : [el('tr', {}, el('td', { colSpan: 3 }, 'Nothing here yet.'))]));
  $('pm').textContent = all.length > LIMIT ? `Showing ${LIMIT} of ${all.length}. Search to find the rest.` : '';
  buttons();
}
function buttons() {
  const n = sel.size;
  $('rm').disabled = !n; $('cs').disabled = !n || !status?.keySet || status.running;
  $('rm').textContent = n ? `Remove ${n} selected` : 'Remove selected'; $('cs').textContent = n ? `Check ${n} selected` : 'Check selected';
  const s = shownPages(); $('all').checked = s.length > 0 && s.every(p => sel.has(p.id));
}
$('all').onchange = e => { for (const p of shownPages()) e.target.checked ? sel.add(p.id) : sel.delete(p.id); drawPages(); };
$('add').onclick = async () => {
  try {
    const r = await call('/api/pages', { text: $('bulk').value });
    const parts = [`Added ${r.added}.`];
    if (r.duplicate) parts.push(`${r.duplicate} already on the list.`);
    if (r.overLimit) parts.push(`${r.overLimit} left out: the limit is ${status.maxPages} pages.`);
    if (r.invalid.length) parts.push(`Not valid, please fix: ${r.invalid.slice(0, 8).join(', ')}${r.invalid.length > 8 ? ` and ${r.invalid.length - 8} more` : ''}.`);
    say('am', parts.join(' '), r.invalid.length || r.overLimit);
    $('bulk').value = r.invalid.join('\n');
    await loadView();
  } catch (e) { say('am', e.message, true); }
};
$('file').onchange = async e => { const f = e.target.files[0]; if (f) { $('bulk').value = await f.text(); say('am', `Loaded ${f.name}. Choose Add to save.`); } e.target.value = ''; };
$('rm').onclick = async () => {
  if (!confirm(`Remove ${sel.size} page(s) and their saved measurements? This can't be undone.`)) return;
  try { const r = await call('/api/pages/delete', { ids: [...sel] }); say('am', `Removed ${r.removed}.`); await loadView(); } catch (e) { say('am', e.message, true); }
};
async function run(ids) {
  try { await call('/api/run', { ids }); show('runs'); await loadStatus(); } catch (e) { $('banner').hidden = false; $('banner').textContent = e.message; }
}
$('run').onclick = () => run();
$('cs').onclick = () => run([...sel]);

function fillConfig() {
  const s = status.settings;
  $('cff').replaceChildren(...Object.entries(FF).map(([k, l]) => el('label', {}, el('input', { type: 'checkbox', value: k, checked: s.formFactors.includes(k) }), ' ' + l)));
  $('col').value = s.collect; $('en').checked = s.scheduleEnabled; $('hr').value = s.hourUtc; $('bs').value = s.batchSize; $('kr').value = s.keepReports;
  $('ex').value = JSON.stringify(s.sitespeed, null, 2);
  $('al').textContent = `For example {"graphite": {"host": "metrics.example.com"}}. You can use: ${status.allowed.join(', ')}.`;
  say('cm', '');
}
$('cf').onsubmit = async e => {
  e.preventDefault();
  let extra;
  try { extra = JSON.parse($('ex').value.trim() || '{}'); } catch (x) { return say('cm', `The JSON has a mistake: ${x.message}`, true); }
  try {
    status.settings = await call('/api/settings', { formFactors: [...document.querySelectorAll('#cff input:checked')].map(i => i.value), collect: $('col').value, scheduleEnabled: $('en').checked, hourUtc: Number($('hr').value), batchSize: Number($('bs').value), keepReports: Number($('kr').value), sitespeed: extra });
    devices(); await loadView(); say('cm', 'Saved. The next check uses it.');
  } catch (x) { say('cm', x.message, true); }
};

const RUN = { running: 'Running', done: 'Done', partial: 'Some pages failed', failed: 'Failed', interrupted: 'Stopped by a restart' };
function drawRuns() {
  $('rr').replaceChildren(...(status.runs.length ? status.runs.map(r => {
    const b = el('button', { className: 'b', type: 'button' }, 'Show log');
    b.onclick = async () => { $('log').hidden = false; $('log').textContent = (await call('/api/log?id=' + r.id)).log || 'Nothing logged yet.'; $('log').scrollIntoView({ block: 'nearest' }); };
    const links = r.reports.flatMap((d, i) => [i ? ', ' : null, el('a', { href: `/reports/${r.id}/${d}/index.html`, target: '_blank', rel: 'noopener' }, r.reports.length === 1 ? 'Open' : d.startsWith('retry') ? 'retry' : d)]);
    return el('tr', {}, el('td', { className: 's' }, new Date(r.started_at).toLocaleString(), el('span', { className: 'muted' }, r.trigger === 'schedule' ? ' daily' : ' manual')), el('td', {}, RUN[r.status]),
      ...[r.total, r.ok, r.nodata, r.failed].map(n => el('td', { className: 'n' }, String(n))), el('td', {}, ...(links.length ? links : ['–'])), el('td', {}, b));
  }) : [el('tr', {}, el('td', { colSpan: 8 }, 'No checks yet.'))]));
}
function devices() {
  const keep = $('ff').value;
  $('ff').replaceChildren(...status.settings.formFactors.map(f => new Option(FF[f], f)));
  if (status.settings.formFactors.includes(keep)) $('ff').value = keep;
}
$('back').onclick = closeDetail;
$('ff').onchange = loadView;
for (const i of ['dom', 'st']) $(i).onchange = drawResults;
$('q').oninput = drawResults; $('pq').oninput = drawPages;
$('out').onclick = async () => { await call('/api/logout', {}); location.href = '/login.html'; };
$('hr').replaceChildren(...Array.from({ length: 24 }, (_, h) => new Option(`${String(h).padStart(2, '0')}:00 UTC`, h)));

(async () => {
  await loadStatus(); devices(); await loadView();
  const t = location.hash.slice(1);
  show(['results', 'pages', 'config', 'runs'].includes(t) ? t : view.pages.length ? 'results' : 'pages');
  const loop = async () => { try { await loadStatus(); buttons(); } catch {} setTimeout(loop, status.running ? 3000 : 20000); };
  setTimeout(loop, 3000);
})();
