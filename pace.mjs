// Loaded before sitespeed.io. It asks for many pages at the same time, but Google
// allows 150 CrUX requests a minute, so each request is only opened in its turn.
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';

const GAP = Number(process.env.CRUX_GAP_MS || 440);
const request = https.request;
let next = 0;
https.request = function (options, onResponse, ...rest) {
  if (options?.host !== 'chromeuxreport.googleapis.com') return request.call(this, options, onResponse, ...rest);
  const queued = new EventEmitter();
  let body = '';
  queued.write = chunk => { body += chunk; return true; };
  queued.end = () => {
    const at = Math.max(Date.now(), next);
    next = at + GAP;
    setTimeout(() => {
      const req = request(options, onResponse);
      req.on('error', e => queued.emit('error', e));
      req.setTimeout?.(30_000, () => req.destroy(new Error('Google did not answer in 30 seconds')));
      req.write(body);
      req.end();
    }, at - Date.now());
    return queued;
  };
  return queued;
};
syncBuiltinESMExports();
