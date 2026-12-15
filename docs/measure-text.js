#!/usr/bin/env node
//
// Ink width of a string in one of the AP's own fonts, from the .vlw metrics
// rather than from a characters-per-pixel average.
//
//   node measure-text.js bahnschrift30 "Fulladdad" "Ingen bil" ...
//
// .vlw layout: six big-endian int32 of header (glyphCount, version, size,
// mboxHeight, ascent, descent), then seven int32 per glyph (codepoint, height,
// width, advance, topExtent, leftExtent, padding).
//
// U+0020 is absent from these fonts; the renderer substitutes a 7 px advance.

const fs = require('fs');
const http = require('http');
const path = require('path');
const AP = process.env.OEPL_AP || '192.168.111.179';
const SPACE_ADVANCE = 7;

// The fonts are not kept in the repo; they are fetched from the AP on first use
// and cached next to the script. A plain GET on /fonts/<name>.vlw returns 404
// with an empty body - the editor endpoint is what serves it.
function fetchFont(name, file) {
  return new Promise((resolve, reject) => {
    const p = `/edit?download=${encodeURIComponent(`/fonts/${name}.vlw`)}`;
    http.get({ host: AP, path: p, timeout: 20000 }, (res) => {
      const c = [];
      res.on('data', (d) => c.push(d));
      res.on('end', () => {
        const b = Buffer.concat(c);
        if (res.statusCode !== 200 || !b.length) return reject(new Error(`${name}: HTTP ${res.statusCode}`));
        fs.writeFileSync(file, b);
        resolve();
      });
    }).on('error', reject);
  });
}

async function ensureFont(name) {
  const file = path.join(__dirname, `${name}.vlw`);
  if (!fs.existsSync(file)) await fetchFont(name, file);
  return file;
}

function loadVlw(file) {
  const b = fs.readFileSync(file);
  const n = b.readInt32BE(0);
  const font = { glyphs: {}, ascent: b.readInt32BE(16), descent: b.readInt32BE(20) };
  for (let i = 0; i < n; i++) {
    const o = 24 + i * 28;
    font.glyphs[b.readInt32BE(o)] = {
      height: b.readInt32BE(o + 4), width: b.readInt32BE(o + 8),
      advance: b.readInt32BE(o + 12), topExtent: b.readInt32BE(o + 16),
      leftExtent: b.readInt32BE(o + 20),
    };
  }
  return font;
}

function measure(font, s) {
  let adv = 0, missing = [], top = -99, bottom = -99;
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp === 32) { adv += SPACE_ADVANCE; continue; }
    const g = font.glyphs[cp];
    if (!g) { missing.push(ch); adv += SPACE_ADVANCE; continue; }
    adv += g.advance;
    const t = font.ascent - g.topExtent;          // ink top, relative to y
    const bt = t + g.height - 1;                   // ink bottom, relative to y
    if (top === -99 || t < top) top = t;
    if (bottom === -99 || bt > bottom) bottom = bt;
  }
  return { advance: adv, inkTop: top, inkBottom: bottom, missing };
}

const [, , name, ...strings] = process.argv;
(async () => {
  const font = loadVlw(await ensureFont(name));
  console.log(`${name}: ascent ${font.ascent} descent ${font.descent} glyphs ${Object.keys(font.glyphs).length}`);
  for (const s of strings) {
    const m = measure(font, s);
    console.log(`${String(m.advance).padStart(4)} px  ink y${m.inkTop}..y${m.inkBottom}  ${m.missing.length ? `SAKNAS: ${m.missing.join('')}  ` : ''}"${s}"`);
  }
})().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
