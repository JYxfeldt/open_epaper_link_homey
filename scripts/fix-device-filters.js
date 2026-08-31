'use strict';

/**
 * The twelve "show ..." action cards each carried a hard-coded allowlist of
 * driver ids on their device argument:
 *
 *   "filter": "driver_id=solum-29|solum-154|newton-m3-29|solum-42|m2-29-uc8151|m2-74"
 *
 * Homey exposes a flow card as a per-device card (`homey:device:<id>:<card>`)
 * only for devices whose driver appears in that `driver_id=` list. A tag on any
 * other driver therefore has no "Display JSON template" card at all, and an
 * Advanced Flow referencing such a card silently does nothing -- no error, no
 * log line, the chain just stops. That already excluded shipped models such as
 * tlsr-bwr-4-2-63, and after the move to a single generic `tag` driver it
 * excluded every newly paired tag.
 *
 * The filter cannot simply be dropped or switched to a capability filter: the
 * `driver_id=` list is exactly what makes these device cards. Without it Homey
 * registers them as app-level cards instead, which changes their URI and breaks
 * every existing Flow that uses them (and fails `validate --level publish` with
 * "Missing [[Id]] in titleFormatted").
 *
 * So the list is kept, but regenerated from the drivers that actually exist.
 * Re-run this script whenever a driver is added or removed.
 *
 * Usage: node scripts/fix-device-filters.js [--check]
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FLOW = path.join(ROOT, '.homeycompose', 'flow');
const CARD_DIRS = ['actions', 'triggers', 'conditions']
  .map((d) => path.join(FLOW, d))
  .filter((d) => fs.existsSync(d));
const APP_JSON = path.join(ROOT, 'app.json');
const CHECK = process.argv.includes('--check');

const FILTER_RE = /"filter"(\s*):(\s*)"driver_id=[^"]*"/g;

function driverIds() {
  const dirs = fs.readdirSync(path.join(ROOT, 'drivers'), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  if (dirs.length === 0) throw new Error('no drivers found');
  return dirs;
}

const ids = driverIds();
const filter = `driver_id=${ids.join('|')}`;
console.log(`${ids.length} drivers -> filter is ${filter.length} characters\n`);

function fix(file) {
  const before = fs.readFileSync(file, 'utf8');
  const hits = (before.match(FILTER_RE) || []).length;
  if (hits === 0) return 0;
  const after = before.replace(FILTER_RE, `"filter"$1:$2"${filter}"`);
  JSON.parse(after); // fail loudly rather than write broken JSON
  const changed = after !== before;
  if (!CHECK && changed) fs.writeFileSync(file, after);
  let status = ' - already current';
  if (changed) status = CHECK ? ' - OUT OF DATE' : ' - updated';
  console.log(`${hits} filter(s) in ${path.relative(ROOT, file)}${status}`);
  return changed ? hits : 0;
}

let total = 0;
for (const dir of CARD_DIRS) {
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    total += fix(path.join(dir, name));
  }
}
total += fix(APP_JSON);

console.log(`\n${total} filter(s) ${CHECK ? 'out of date' : 'updated'}.`);
if (CHECK && total > 0) process.exitCode = 1;
