#!/usr/bin/env node
//
// Probe for Display 08: fetch /current/<MAC>.raw from the AP, record the ETag,
// decode the framebuffer and print it as ASCII so the actual ink can be read.
//
//   node panel-probe.js                 fetch, decode, print ASCII
//   node panel-probe.js --etag          fetch headers only (ETag + length)
//
// The AP stores the M3 2.9" buffer portrait (rotatebuffer=3) and turns it, so
// the decoded plane is rotated here to match the landscape the templates use.

const http = require('http');
const zlib = require('zlib');

const AP = process.env.OEPL_AP || '192.168.111.179';
const MAC = process.env.OEPL_MAC || '00007E1FB84FB29F';

function get(path, method = 'GET') {
  return new Promise((resolve) => {
    const r = http.request({ host: AP, path, method, timeout: 20000 }, (res) => {
      const c = [];
      res.on('data', (x) => c.push(x));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(c) }));
    });
    r.on('timeout', () => { r.destroy(); resolve({ err: 'timeout' }); });
    r.on('error', (e) => resolve({ err: e.code || e.message }));
    r.end();
  });
}

// Measured wire format of /current/<MAC>.raw on this AP: 4 bytes of
// little-endian uncompressed length, then a zlib stream. Inside that stream
// sit 6 bytes of image header and then the 1-bit planes.
function inflate(buf) {
  const want = buf.readUInt32LE(0);
  try {
    const data = zlib.inflateSync(buf.subarray(4));
    return { data, how: `len-prefixed zlib (declared ${want})` };
  } catch (e) { /* fall through */ }
  for (const fn of [zlib.inflateSync, zlib.inflateRawSync, zlib.gunzipSync]) {
    try { return { data: fn(buf), how: fn.name }; } catch (e2) { /* next */ }
  }
  return { data: buf, how: 'plain' };
}

// 1 bit per pixel, MSB first, row-major over the STORED (portrait) geometry.
function plane(data, off, w, h) {
  const stride = Math.ceil(w / 8);
  const px = [];
  for (let y = 0; y < h; y++) {
    const row = [];
    for (let x = 0; x < w; x++) {
      const b = data[off + y * stride + (x >> 3)];
      row.push(b === undefined ? 0 : (b >> (7 - (x & 7))) & 1);
    }
    px.push(row);
  }
  return px;
}

// rotatebuffer=3 -> the stored portrait is turned 90 degrees ANTI-clockwise to
// get the landscape the templates are written in. Verified by reading the text
// off the rendered PNG: clockwise came out upside down.
function rot90cw(px) {
  const h = px.length, w = px[0].length;
  const out = [];
  for (let x = w - 1; x >= 0; x--) {
    const row = [];
    for (let y = 0; y < h; y++) row.push(px[y][x]);
    out.push(row);
  }
  return out;
}

// Minimal RGB PNG writer, so the panel can be looked at rather than guessed at.
function png(file, blackPx, redPx, scale = 2) {
  const fs = require('fs');
  const h = blackPx.length, w = blackPx[0].length;
  const W = w * scale, H = h * scale;
  const raw = Buffer.alloc((W * 3 + 1) * H);
  let p = 0;
  for (let y = 0; y < H; y++) {
    raw[p++] = 0;
    for (let x = 0; x < W; x++) {
      const sy = (y / scale) | 0, sx = (x / scale) | 0;
      const b = blackPx[sy][sx] === 1;
      const r = redPx && redPx[sy][sx] === 1;
      const c = r ? [200, 0, 0] : (b ? [0, 0, 0] : [255, 255, 255]);
      raw[p++] = c[0]; raw[p++] = c[1]; raw[p++] = c[2];
    }
  }
  const crcTab = [];
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTab[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTab[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]));
  return file;
}

// Ink extents of each connected run of dark pixels, so a text row's real width
// is measured off the panel instead of counted in characters.
function rowBands(blackPx, redPx, yFrom, yTo) {
  const w = blackPx[0].length;
  const cols = [];
  for (let x = 0; x < w; x++) {
    let on = false;
    for (let y = yFrom; y <= yTo && y < blackPx.length; y++) {
      if (blackPx[y][x] === 1 || (redPx && redPx[y][x] === 1)) { on = true; break; }
    }
    cols.push(on);
  }
  const runs = [];
  let start = -1;
  for (let x = 0; x <= w; x++) {
    if (cols[x] && start < 0) start = x;
    else if (!cols[x] && start >= 0) {
      if (runs.length && start - runs[runs.length - 1][1] <= 6) runs[runs.length - 1][1] = x - 1;
      else runs.push([start, x - 1]);
      start = -1;
    }
  }
  return runs.map(([a, b]) => ({ x0: a, x1: b, w: b - a + 1 }));
}

function ascii(blackPx, redPx) {
  const h = blackPx.length, w = blackPx[0].length;
  const lines = [];
  for (let y = 0; y < h; y++) {
    let s = '';
    for (let x = 0; x < w; x++) {
      const b = blackPx[y][x] === 1;           // 0 = ink on these panels
      const r = redPx && redPx[y][x] === 1;
      s += r ? 'R' : (b ? '#' : '.');
    }
    lines.push(s);
  }
  return lines.join('\n');
}

(async () => {
  // A plain GET on a stored path can 404 with an empty body; the editor
  // endpoint is what actually serves it. Try both and keep whichever answers.
  const cand = [`/current/${MAC}.raw`, `/edit?download=%2F${MAC}.raw`, `/edit?download=%2Fcurrent%2F${MAC}.raw`];
  let path = null, r = null;
  for (const p of cand) {
    const h = await get(p, 'HEAD');
    const g = await get(p);
    console.log(`${p}: HEAD ${h.status} etag=${h.headers && h.headers.etag} | GET ${g.status} bytes=${g.buf ? g.buf.length : 0} etag=${g.headers && g.headers.etag} lastmod=${g.headers && g.headers['last-modified']}`);
    if (!r && g.status === 200 && g.buf.length > 0) { r = g; path = p; }
  }
  if (process.argv.includes('--etag')) return;
  if (!r) return console.log('no endpoint served the buffer');
  console.log(`GET  ${path}: status=${r.status} etag=${r.headers.etag} bytes=${r.buf.length}`);
  console.log('first 8 bytes:', r.buf.subarray(0, 8).toString('hex'));

  const { data, how } = inflate(r.buf);
  console.log(`decoded via ${how}: ${data.length} bytes`);

  // Candidate stored geometries for a 2.9" M3 tag.
  const cands = [[168, 384], [128, 296], [128, 384], [152, 296]];
  for (const [w, h] of cands) {
    const one = Math.ceil(w / 8) * h;
    console.log(`  stored ${w}x${h}: 1 plane ${one} B, 2 planes ${one * 2} B ${data.length === one ? '<= 1-plane match' : ''}${data.length === one * 2 ? '<= 2-plane match' : ''}`);
  }

  const W = Number(process.env.PW || 168), H = Number(process.env.PH || 384);
  const HDR = Number(process.env.PHDR === undefined ? 6 : process.env.PHDR);
  console.log('image header:', data.subarray(0, 6).toString('hex'));
  const one = Math.ceil(W / 8) * H;
  const black = rot90cw(plane(data, HDR, W, H));
  const red = data.length >= HDR + one * 2 ? rot90cw(plane(data, HDR + one, W, H)) : null;
  console.log(`rendered landscape ${black[0].length}x${black.length}${red ? ' (+red plane)' : ''}`);

  const out = process.env.PNG || 'display08.png';
  png(out, black, red, 2);
  console.log('wrote', out);

  // Ink width per text band of the robot board: heading, then the three rows.
  // Bands follow the template geometry: a row is drawn at ROW_Y[i], its status
  // ink runs y..y+26 and its detail line, a baseline at y+35, inks y+24..y+34.
  const ROW_Y = [34, 78, 122];
  const bands = { rubrik: [0, 28] };
  ROW_Y.forEach((y, i) => {
    bands[`rad${i + 1} status`] = [y, y + 22];
    bands[`rad${i + 1} detalj`] = [y + 24, y + 34];
  });
  for (const [label, [a, b]] of Object.entries(bands)) {
    const runs = rowBands(black, red, a, b);
    if (!runs.length) { console.log(`${label.padEnd(12)} y${a}-${b}: tomt`); continue; }
    console.log(`${label.padEnd(12)} y${a}-${b}: ${runs.map((r) => `${r.x0}-${r.x1} (${r.w}px)`).join('  ')}  högsta x=${runs[runs.length - 1].x1}`);
  }
  if (process.argv.includes('--ascii')) console.log(ascii(black, red));
})();
