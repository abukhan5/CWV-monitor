// The dashboard: one domain or page, phone and desktop side by side, over a chosen time range.
// Shared helpers ($, el, call, M, FF, fmt, grade, mark, verdict, date) live in app.js.
const DEV = { PHONE: 'var(--c-phone)', DESKTOP: 'var(--c-desktop)', TABLET: 'var(--c-tablet)', ALL: 'var(--c-all)' };
const NS = 'http://www.w3.org/2000/svg';
const svgEl = (t, a, txt) => { const n = document.createElementNS(NS, t); for (const [k, v] of Object.entries(a)) n.setAttribute(k, v); if (txt !== undefined) n.textContent = txt; return n; };
const dash = { scope: 'origin', target: '', all: {}, seq: 0 };
const swatch = f => el('i', { className: 'swatch', style: `background:${DEV[f]}`, ariaHidden: 'true' });

function dashDevices() {
  const conf = status.settings.formFactors;
  const v = $('dv').value;
  return conf.includes(v) ? [v] : conf;
}
function fillDevices() {
  const conf = status.settings.formFactors, keep = $('dv').value;
  $('dv').replaceChildren(...(conf.length > 1 ? [new Option(conf.length === 2 ? conf.map((f, i) => i ? FF[f].toLowerCase() : FF[f]).join(' and ') : 'All chosen devices', 'both')] : []), ...conf.map(f => new Option(FF[f], f)));
  if ([...$('dv').options].some(o => o.value === keep)) $('dv').value = keep;
}
function fillTargets() {
  const hosts = view.domains.map(d => d.host);
  let host = dash.scope === 'origin' ? dash.target : view.pages.find(p => p.url === dash.target)?.host;
  if (!hosts.includes(host)) { host = (view.domains.find(d => d.data?.status === 'ok') ?? view.domains[0])?.host ?? ''; dash.scope = 'origin'; dash.target = host; }
  $('dd').replaceChildren(...hosts.map(h => new Option(h, h)));
  $('dd').value = host;
  $('dp').replaceChildren(new Option('Whole domain', ''), ...view.pages.filter(p => p.host === host).map(p => { const u = new URL(p.url); return new Option(u.pathname + u.search, p.url); }));
  $('dp').value = dash.scope === 'url' ? dash.target : '';
}

async function loadDashboard() {
  fillDevices(); fillTargets();
  $('dsum').hidden = !dash.target;
  if (!dash.target) { $('dt').textContent = 'No pages yet'; $('ds').textContent = 'Add some under Domains and URLs, then choose Check now.'; for (const i of ['charts', 'dkey', 'ht', 'cmp']) $(i).replaceChildren(); return; }
  const seq = ++dash.seq, ffs = dashDevices();
  $('charts').style.opacity = .5;
  const [series, overviews] = await Promise.all([
    Promise.all(ffs.map(f => call(`/api/history?scope=${dash.scope}&ff=${f}&target=${encodeURIComponent(dash.target)}`))),
    Promise.all(ffs.map(f => call('/api/overview?ff=' + f)))
  ]);
  if (seq !== dash.seq) return;
  $('charts').style.opacity = 1;
  const days = Number($('dr').value), last = series.flat().map(r => r.day).sort().at(-1);
  const from = days && last ? new Date(Date.parse(last) - days * 864e5).toISOString().slice(0, 10) : '';
  dash.data = ffs.map((f, i) => ({ f, pts: series[i].filter(r => r.day >= from) }));
  dash.compare = ffs.map((f, i) => ({ f, ...overviews[i] }));
  drawDashboard();
}

function change(k, pts) {
  const v = pts.filter(p => p[k] !== null);
  if (v.length < 2) return null;
  const d = v.at(-1)[k] - v[0][k], flat = k === 'cls' ? Math.abs(d) < .005 : Math.abs(d) < v[0][k] * .01;
  return flat ? 'no change' : `${fmt(k, Math.abs(d))} ${d > 0 ? 'worse' : 'better'}`;
}
function drawDashboard() {
  const has = dash.data.some(s => s.pts.length), first = dash.data.flatMap(s => s.pts.map(p => p.day)).sort();
  $('dt').textContent = dash.target;
  $('ds').textContent = has ? `${dash.scope === 'origin' ? 'Whole domain' : 'This page'}, real Chrome users, 75th percentile. ${date(first[0])} to ${date(first.at(-1))}. Each point covers the 28 days before it. Small text in the table shows the change over this time range.`
    : 'No data for this choice yet. Choose Check now if it is new. Google leaves out pages and domains with few Chrome visitors.';
  const keys = Object.keys(M);
  $('dsum').hidden = !has;
  $('dsum').replaceChildren(el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Device'), el('th', {}, 'Core Web Vitals'), ...keys.map(k => el('th', { className: 'n' }, k.toUpperCase())))),
    el('tbody', {}, ...dash.data.map(({ f, pts }) => {
      const d = pts.at(-1), v = d ? verdict({ ...d, status: 'ok' }) : 'nodata';
      return el('tr', {}, el('td', { className: 's' }, swatch(f), FF[f]), el('td', {}, mark(v, VERDICT[v])), ...keys.map(k => {
        const td = metric(k, d && { ...d, status: 'ok' }), c = change(k, pts);
        if (c) td.append(el('small', {}, c));
        return td;
      }));
    }))));
  $('dkey').replaceChildren(...(dash.data.length > 1 ? dash.data.map(({ f }) => el('span', {}, swatch(f), FF[f])) : []), el('span', {}, el('i', { className: 'zone zg' }), 'Good'), el('span', {}, el('i', { className: 'zone zn' }), 'Needs improvement'), el('span', {}, el('i', { className: 'zone zp' }), 'Poor'));
  $('charts').replaceChildren(...(has ? keys.map(trend) : []));
  const all = [...new Set(first)].reverse();
  $('ht').replaceChildren(el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Data until'), el('th', {}, 'Device'), ...keys.map(k => el('th', { className: 'n' }, k.toUpperCase())))),
    el('tbody', {}, ...all.flatMap(day => dash.data.flatMap(({ f, pts }) => { const p = pts.find(x => x.day === day); return p ? [el('tr', {}, el('td', { className: 's' }, date(day)), el('td', {}, FF[f]), ...keys.map(k => el('td', { className: 'n' }, fmt(k, p[k]))))] : []; })))));
  drawCompare();
}

function trend(k) {
  const lines = dash.data.map(s => ({ f: s.f, pts: s.pts.filter(p => p[k] !== null) })).filter(s => s.pts.length);
  const box = el('div', { className: 'panel chart' }, el('h2', {}, M[k].name));
  if (!lines.length) { box.append(el('p', { className: 'muted' }, 'Google has no data for this metric.')); return box; }
  box.append(el('div', { className: 'now' }, ...lines.map(s => { const v = s.pts.at(-1)[k], g = grade(k, v); return el('div', {}, el('b', {}, swatch(s.f), fmt(k, v)), mark(g, LABEL[g])); })));
  const W = 400, H = 190, L = 48, R = 12, T = 8, B = 22, base = H - B, [good, poor] = M[k].t;
  const max = Math.max(good * 1.3, ...lines.flatMap(s => s.pts.map(p => p[k] * 1.12)));
  const ts = lines.flatMap(s => s.pts.map(p => Date.parse(p.day))), t0 = Math.min(...ts), t1 = Math.max(...ts), one = t0 === t1;
  const x = d => one ? (L + W - R) / 2 : L + (Date.parse(d) - t0) / (t1 - t0) * (W - L - R), y = v => T + (1 - v / max) * (base - T);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: 0, 'aria-label': `${M[k].name} over time. Latest: ${lines.map(s => `${FF[s.f]} ${fmt(k, s.pts.at(-1)[k])}`).join(', ')}` });
  for (const [lo, hi, c] of [[0, good, 'good'], [good, poor, 'warn'], [poor, max, 'bad']]) if (lo < max) svg.append(svgEl('rect', { x: L, width: W - L - R, y: y(Math.min(hi, max)), height: y(lo) - y(Math.min(hi, max)), fill: `var(--${c})`, opacity: .09 }));
  const short = v => fmt(k, v).replace(/\.00 s| ms$/, m => m === ' ms' ? ' ms' : ' s').replace(/(\.\d)0 s/, '$1 s');
  for (const t of [0, good, poor]) if (t < max) svg.append(svgEl('line', { x1: L, x2: W - R, y1: y(t), y2: y(t), stroke: t ? 'var(--line)' : 'var(--axis)' }), svgEl('text', { x: L - 6, y: y(t) + 4, 'text-anchor': 'end' }, t ? short(t) : '0'));
  const cross = svgEl('line', { y1: T, y2: base, stroke: 'var(--axis)', visibility: 'hidden' });
  svg.append(cross);
  for (const s of lines) {
    let d = '';
    s.pts.forEach((p, i) => { d += (i && Date.parse(p.day) - Date.parse(s.pts[i - 1].day) < 22 * 864e5 ? 'L' : 'M') + `${x(p.day).toFixed(1)},${y(p[k]).toFixed(1)}`; });
    svg.append(svgEl('path', { d, fill: 'none', stroke: DEV[s.f], 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    s.dot = svgEl('circle', { r: 4.5, fill: DEV[s.f], stroke: 'var(--surface)', 'stroke-width': 2 });
    svg.append(s.dot);
  }
  const iso = t => new Date(t).toISOString().slice(0, 10);
  svg.append(svgEl('text', { x: one ? x(iso(t0)) : L, y: H - 5, 'text-anchor': one ? 'middle' : 'start' }, date(iso(t0))));
  if (!one) svg.append(svgEl('text', { x: W - R, y: H - 5, 'text-anchor': 'end' }, date(iso(t1))));
  const tip = el('div', { className: 'tip', hidden: true });
  const daysAll = [...new Set(lines.flatMap(s => s.pts.map(p => p.day)))].sort();
  let at = daysAll.length - 1;
  const rest = () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); for (const s of lines) { const p = s.pts.at(-1); s.dot.setAttribute('visibility', 'visible'); s.dot.setAttribute('cx', x(p.day)); s.dot.setAttribute('cy', y(p[k])); } };
  const point = i => {
    at = Math.min(Math.max(i, 0), daysAll.length - 1);
    const day = daysAll[at], r = svg.getBoundingClientRect(), o = box.getBoundingClientRect();
    cross.setAttribute('x1', x(day)); cross.setAttribute('x2', x(day)); cross.setAttribute('visibility', 'visible');
    tip.replaceChildren(el('div', {}, date(day)));
    for (const s of lines) {
      const p = s.pts.find(q => q.day === day);
      s.dot.setAttribute('visibility', p ? 'visible' : 'hidden');
      if (!p) continue;
      s.dot.setAttribute('cx', x(day)); s.dot.setAttribute('cy', y(p[k]));
      tip.append(el('div', {}, swatch(s.f), `${FF[s.f]} ${fmt(k, p[k])}`));
    }
    tip.hidden = false;
    tip.style.left = Math.min(Math.max(x(day) / W * r.width + r.left - o.left, 75), box.clientWidth - 75) + 'px';
    tip.style.top = r.top - o.top - 4 + 'px';
  };
  svg.onpointermove = e => { const r = svg.getBoundingClientRect(), px = (e.clientX - r.left) / r.width * W; point(daysAll.reduce((b, d, i) => Math.abs(x(d) - px) < Math.abs(x(daysAll[b]) - px) ? i : b, 0)); };
  svg.onpointerleave = svg.onblur = rest;
  svg.onfocus = () => { if (svg.matches(':focus-visible')) point(at); };
  svg.onkeydown = e => { const m = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (m) { e.preventDefault(); point(at + m); } };
  rest();
  box.append(svg, tip);
  for (const s of lines) {
    const d = s.pts.at(-1).dist?.[k];
    if (!d) continue;
    const pc = d.map(v => Math.round(v * 100));
    box.append(el('div', { className: 'share' }, el('span', {}, FF[s.f]), el('div', { className: 'dist', role: 'img', ariaLabel: `${FF[s.f]} visits: ${pc[0]}% good, ${pc[1]}% needs improvement, ${pc[2]}% poor`, title: `${pc[0]}% good, ${pc[1]}% needs improvement, ${pc[2]}% poor` }, ...d.map(v => el('span', { style: `flex:${v || .001}` }))), el('span', { className: 'n' }, `${pc[0]}% good`)));
  }
  return box;
}

function drawCompare() {
  const host = $('dd').value, k = $('ck').value, level = $('cl').value || 'domains';
  $('cl').replaceChildren(new Option('All domains', 'domains'), new Option(`Pages on ${host}`, 'pages'));
  $('cl').value = level;
  const items = new Map();
  for (const o of dash.compare) for (const it of level === 'domains' ? o.domains : o.pages.filter(p => p.host === host)) {
    const id = it.host && level === 'domains' ? it.host : it.url, v = it.data?.status === 'ok' ? it.data[k] : null;
    if (!items.has(id)) items.set(id, {});
    if (v !== null) items.get(id)[o.f] = v;
  }
  const rows = [...items].filter(([, v]) => Object.keys(v).length).sort((a, b) => Math.max(...Object.values(b[1])) - Math.max(...Object.values(a[1])));
  const max = Math.max(M[k].t[1] * 1.05, ...rows.flatMap(([, v]) => Object.values(v)));
  const pos = v => `${v / max * 100}%`;
  $('cmp').replaceChildren(...(rows.length ? rows.slice(0, 20).map(([id, v]) => {
    const b = el('button', { type: 'button', className: 'link' }, level === 'pages' ? new URL(id).pathname + new URL(id).search : id);
    b.onclick = () => openDashboard(level === 'pages' ? 'url' : 'origin', id);
    return el('div', { className: 'cmp' }, b, el('div', { className: 'bars' }, ...M[k].t.map(t => el('i', { className: 'limit', style: `--p:${t / max}` })),
      ...dash.compare.filter(o => v[o.f] !== undefined).map(o => el('div', { className: 'barline', title: `${FF[o.f]}: ${fmt(k, v[o.f])}, ${LABEL[grade(k, v[o.f])].toLowerCase()}` }, el('span', { className: 'track' }, el('span', { className: 'fill', style: `width:${pos(v[o.f])};background:${DEV[o.f]}` })), mark(grade(k, v[o.f]), fmt(k, v[o.f]))))));
  }) : [el('p', { className: 'muted' }, 'No data to compare yet.')]));
  $('cn').textContent = rows.length ? `Slowest first${rows.length > 20 ? `, showing 20 of ${rows.length}` : ''}. The two upright lines mark ${fmt(k, M[k].t[0])} (good up to here) and ${fmt(k, M[k].t[1])} (poor beyond here).` : '';
}

function openDashboard(scope, target) {
  dash.scope = scope; dash.target = target;
  show('dashboard'); loadDashboard(); scrollTo(0, 0);
}
async function initDashboard() {
  $('ck').replaceChildren(...Object.entries(M).map(([k, m]) => new Option(m.name, k)));
  $('dd').onchange = () => { dash.scope = 'origin'; dash.target = $('dd').value; loadDashboard(); };
  $('dp').onchange = () => { dash.scope = $('dp').value ? 'url' : 'origin'; dash.target = $('dp').value || $('dd').value; loadDashboard(); };
  $('dv').onchange = $('dr').onchange = loadDashboard;
  $('ck').onchange = $('cl').onchange = drawCompare;
  await loadDashboard();
}
