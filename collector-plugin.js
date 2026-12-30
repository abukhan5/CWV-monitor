// A small sitespeed.io plugin. It listens for the CrUX plugin's messages and
// writes each result as one JSON line, so the server can store it.
import { appendFileSync } from 'node:fs';

const FILE = process.env.CWV_COLLECT_FILE;
const M = {
  lcp: 'LARGEST_CONTENTFUL_PAINT_MS',
  inp: 'INTERACTION_TO_NEXT_PAINT_MS',
  cls: 'CUMULATIVE_LAYOUT_SHIFT_SCORE',
  fcp: 'FIRST_CONTENTFUL_PAINT_MS',
  ttfb: 'TIME_TO_FIRST_BYTE_MS'
};

function row(scope, target, formFactor, d) {
  if (!d) return;
  const out = { scope, target, formFactor };
  if (d.error) {
    out.status = d.error.code === 404 ? 'nodata' : 'error';
    out.code = d.error.code;
    out.error = String(d.error.message || '').slice(0, 300);
  } else {
    out.status = 'ok';
    for (const [k, name] of Object.entries(M)) {
      if (d[name]?.p75 === undefined) continue;
      out[k] = Number(d[name].p75);
      out[k + 'Dist'] = [d[name].fast ?? 0, d[name].moderate ?? 0, d[name].slow ?? 0];
    }
    const p = d.data?.record?.collectionPeriod?.lastDate;
    if (p) out.periodEnd = [p.year, String(p.month).padStart(2, '0'), String(p.day).padStart(2, '0')].join('-');
  }
  appendFileSync(FILE, JSON.stringify(out) + '\n');
}

export default class Collector {
  constructor(options, context, queue) {
    this.name = 'cwv-collector';
    this.options = options;
    this.context = context;
    this.queue = queue;
  }
  getName() { return this.name; }
  open() {}
  close() {}
  processMessage(message) {
    if (message.type === 'crux.pageSummary') {
      for (const [ff, d] of Object.entries(message.data.loadingExperience || {})) row('url', message.url, ff, d);
    } else if (message.type === 'crux.summary') {
      for (const [ff, d] of Object.entries(message.data.originLoadingExperience || {})) row('origin', message.group, ff, d);
    }
  }
}
