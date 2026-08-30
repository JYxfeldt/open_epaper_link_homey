'use strict';

/**
 * Checks that what a tag is actually showing matches the template that was last
 * uploaded for it.
 *
 * Uploading a JSON template only stores it on the AP. The AP renders it into the
 * tag's framebuffer and pushes it at the tag's next check-in, which can be more
 * than half an hour later. Until then `/current/<mac>.raw` still holds the
 * previous picture, so "the AP accepted the upload" says nothing about what is
 * on the wall - and a test template left behind can sit there for a long time.
 *
 * The AP serves an ETag on every file in /current that is the file's
 * modification time as a Unix timestamp, so the check is exact: the framebuffer
 * must be newer than the template it is supposed to render.
 *
 * Tags in content mode 20 mirror another tag and pick the change up on their own
 * schedule, so every mirror of the given tag is checked too.
 *
 * A board that rewrites itself on a schedule is briefly "behind" straight after
 * every write, so a panel counts as current when its framebuffer is no more than
 * --tolerance minutes older than the template. The default of 15 matches a
 * quarter-hourly board: anything older than that has missed a whole cycle.
 *
 * Usage:
 *   node scripts/verify-panel.js <ap-host> <mac> [--wait <minutes>] [--tolerance <minutes>]
 *
 * Exits 0 when every panel is current, 1 when one is still stale.
 */

const http = require('http');
const path = require('path');

const RAW_IMAGE = path.join(__dirname, '..', 'lib', 'rawImage');
// eslint-disable-next-line import/no-dynamic-require
const { decodeRawImage } = require(RAW_IMAGE);

const AP = process.argv[2];
const MAC = (process.argv[3] || '').toUpperCase();
const waitIdx = process.argv.indexOf('--wait');
const WAIT_MIN = waitIdx > -1 ? Number(process.argv[waitIdx + 1]) : 0;
const tolIdx = process.argv.indexOf('--tolerance');
const TOLERANCE_MIN = tolIdx > -1 ? Number(process.argv[tolIdx + 1]) : 15;

const { log } = console;
function sleep(ms) {
  return new Promise((resolve) => {
    // eslint-disable-next-line homey-app/global-timers
    setTimeout(resolve, ms);
  });
}

function request(p, method, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: AP.split(':')[0], port: AP.split(':')[1] || 80, path: p, method, timeout,
    }, (r) => {
      const c = [];
      r.on('data', (x) => c.push(x));
      r.on('end', () => resolve({
        body: Buffer.concat(c),
        etag: Number.parseInt(String(r.headers.etag || '0').replace(/"/g, ''), 16) || 0,
      }));
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('timeout'));
    });
    req.on('error', reject);
    req.end();
  });
}

const get = (p) => request(p, 'GET');

async function readTags() {
  const out = [];
  let pos = 0;
  for (let i = 0; i < 50; i++) {
    // eslint-disable-next-line no-await-in-loop
    const db = JSON.parse((await get(`/get_db?pos=${pos}`)).body.toString('utf8'));
    out.push(...(db.tags || []));
    if (db.continu === undefined || !db.tags || db.tags.length === 0) break;
    pos += db.tags.length;
  }
  return out;
}

const clock = (t) => new Date(t * 1000).toTimeString().slice(0, 8);

async function inspect(mac, tagType) {
  const r = await get(`/current/${mac}.raw?${Date.now()}`);
  const d = decodeRawImage(r.body, tagType);
  let red = 0;
  for (let p = 0; p < d.width * d.height; p++) {
    if (d.rgb[p * 3] > 150 && d.rgb[p * 3 + 1] < 110 && d.rgb[p * 3 + 2] < 110) red += 1;
  }
  return {
    bytes: r.body.length, rendered: r.etag, red, bpp: d.bpp,
  };
}

async function main() {
  if (!AP || !MAC) {
    log('usage: node scripts/verify-panel.js <ap-host> <mac> [--wait <minutes>]');
    process.exitCode = 2;
    return;
  }

  const all = await readTags();
  const tag = all.find((t) => String(t.mac).toUpperCase() === MAC);
  if (!tag) {
    log(`${MAC} is not in the AP database`);
    process.exitCode = 2;
    return;
  }

  const hex = Number(tag.hwType).toString(16).toUpperCase().padStart(2, '0');
  const tagType = JSON.parse((await get(`/tagtypes/${hex}.json`)).body.toString('utf8'));

  const mirrors = all.filter((t) => {
    try {
      return JSON.parse(t.modecfgjson || '{}').mac === MAC;
    } catch (e) {
      return false;
    }
  });

  const targets = [
    { mac: MAC, alias: tag.alias || MAC },
    ...mirrors.map((m) => ({ mac: String(m.mac).toUpperCase(), alias: `${m.alias || m.mac} (mirror)` })),
  ];

  const deadline = Date.now() + WAIT_MIN * 60000;
  let stale = [];

  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const tpl = await get(`/current/${MAC}.json?${Date.now()}`);
    const stored = JSON.parse(tpl.body.toString('utf8'));
    log(`template stored ${clock(tpl.etag)}  (${stored.length} elements, tolerance ${TOLERANCE_MIN} min)`);

    stale = [];
    for (const t of targets) {
      // eslint-disable-next-line no-await-in-loop
      const r = await inspect(t.mac, tagType);
      const lagMin = (tpl.etag - r.rendered) / 60;
      const ok = lagMin <= TOLERANCE_MIN;
      if (!ok) stale.push(t.alias);
      log(`  ${ok ? 'OK   ' : 'STALE'} ${t.alias.padEnd(22)} rendered ${clock(r.rendered)}`
        + `  ${Math.max(0, Math.round(lagMin))} min behind  ${String(r.bytes).padStart(5)} B`
        + `  bpp=${r.bpp}  red px ${r.red}`);
    }

    if (!stale.length || Date.now() >= deadline) break;
    log(`  ...waiting, ${stale.length} still stale\n`);
    // eslint-disable-next-line no-await-in-loop
    await sleep(60000);
  }

  if (stale.length) {
    log(`\n${stale.join(', ')} is still showing an older picture.`);
    log('The AP only pushes at the tag\'s next check-in; re-run with --wait <minutes> to sit and watch.');
    process.exitCode = 1;
  } else {
    log('\nEvery panel is showing the current template.');
  }
}

main().catch((e) => {
  log('ERR:', e.message);
  process.exitCode = 2;
});
