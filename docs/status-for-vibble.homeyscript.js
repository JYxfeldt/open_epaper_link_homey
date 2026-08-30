// Builds the complete OpenEPaperLink JSON template for the "Status för Vibble"
// board. Everything that needs computing is done here, because a static JSON
// template can only substitute tokens - it cannot branch, format times, or
// grow a variable number of rows.
//
// Argument: six fields separated by "|"
//   0 namnsdag 1, 1 namnsdag 2, 2 dagar till post, 3 postdatum,
//   4 sopor idag (etikett), 5 sopor imorgon (etikett)

const BLACK = 1, RED = 2;
const HDR = 'bahnschrift30', F = 't0_14b_tf';
// Column geometry. The panel is 400x300. LV..DIV is only 78 px wide, so left
// column values have to stay short.
const LL = 10, LV = 100, DIV = 178, RL = 188, RV = 252;
// Deviation rows live in the right column, under the Kyl/frys summary.
const DEV_NAME = RL, DEV_TEMP = 300, DEV_Y0 = 174, DEV_STEP = 20, DEV_MAX = 3;
// "Status för Vibble" measures 219 px in bahnschrift30 with a 2 px left bearing.
const TITLE = 'Status för Vibble', TITLE_X = 88;
const LINE_TOP = 38, LINE_BOT = 232;

const A = (args[0] || '').split('|');
const pick = i => (A[i] || '').trim();

// HomeyScript runs in UTC, so every clock time on the board has to be formatted
// in Homey's own timezone or it reads two hours early in the summer.
let TZ = 'Europe/Stockholm';
try {
  const info = await Homey.system.getInfo();
  if (info && info.timezone) TZ = info.timezone;
} catch (err) { /* keep the default */ }
const hhmm = d => d.toLocaleTimeString('sv-SE', {
  timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false,
});

const devices = await Homey.devices.getDevices();
function capObj(id, c) {
  const d = devices[id];
  if (!d || !d.capabilitiesObj || !d.capabilitiesObj[c]) return null;
  return d.capabilitiesObj[c];
}
function cap(id, c) {
  const o = capObj(id, c);
  if (!o) return null;
  return (o.value === undefined) ? null : o.value;
}

// ---- temperatures -------------------------------------------------------
const ALTAN = '56d0c0fb-9d99-44ac-8b5d-f467fe3a0503';
const POOL  = '26405739-85c2-4857-a567-9d1e4a23558a';
const VP_E  = '74c0d450-7f13-425a-b3cc-fd2e0bed0acc';
const VP_G  = '5ba80cad-900c-4178-a387-e1c9a24d6e9b';

const MODE = { heat:'Värme', cool:'Kyla', auto:'Auto', off:'Av', fan:'Fläkt', dry:'Avfukt' };
const deg = v => (v === null ? '-' : v + ' °C');
const pump = id => {
  const t = cap(id, 'target_temperature');
  const m = cap(id, 'thermostat_mode');
  if (t === null) return '-';
  return t + '° ' + (MODE[m] || m || '?');
};

// ---- outdoor max/min over 24 h ------------------------------------------
// Three independent outdoor sources; the median of their maxima and of their
// minima, so one flaky sensor cannot skew the figure. Knolls grund is a sea
// buoy (water temperature) and the Trafikverket "Fjärryta" feed has been stuck
// at 0 since 2024, so neither is used.
const OUTDOOR = [
  '9d5e8a41-5780-4bf0-979a-dcf5d704391b', // Poolhuset ute (Sonoff, pooldäck)
  'e5d77080-a0c8-46e9-8c2a-438fba267064', // Kneippbyn/Visby (temperatur.nu)
  'ef16bc61-24fb-4870-8afe-14d9a71e6134', // Hamnbacken Visby (Trafikverket)
];

function median(xs) {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const maxima = [], minima = [];
for (const id of OUTDOOR) {
  const logId = 'homey:device:' + id + ':measure_temperature';
  try {
    const e = await Homey.insights.getLogEntries({
      id: logId, uri: 'homey:log:' + logId, resolution: 'last24Hours',
    });
    const nums = (e.values || []).map(v => v.v)
      .filter(n => typeof n === 'number' && isFinite(n));
    if (!nums.length) continue;
    maxima.push(Math.max(...nums));
    minima.push(Math.min(...nums));
  } catch (err) {
    // a missing log just means one fewer source in the median
  }
}
const one = v => (v === null ? null : Math.round(v * 10) / 10);
const hi = one(median(maxima)), lo = one(median(minima));
const outdoor = (hi === null || lo === null) ? '-' : hi + '/' + lo;

// ---- appliances ---------------------------------------------------------
// Home Connect exposes no state capability here, only a remaining time and a
// progress string. Observed on a dryer that was actually running:
//
//   remaining_time  "40:00" -> "39:00", updated every minute
//   progress        "0%", frozen at the moment the programme started
//
// and on a dishwasher that was merely selected:
//
//   remaining_time  "150:00", untouched for 21 hours
//
// So progress is useless on this installation, and what separates a running
// machine from a selected one is whether remaining_time is still being written.
const WASH = '1fd74279-7b1d-49fd-8844-5e4b7d6ba680';
const DRY  = 'd715027b-f2f4-4fdb-8067-2a70e17b28c8';
const DISH = 'ba61b0a6-8bb6-44f3-8d5a-530e1346660c';

// A running machine writes remaining_time about once a minute, so anything this
// old means the value is a leftover from a selection that was never started.
const FRESH_MS = 20 * 60 * 1000;

function appliance(id) {
  const rt = capObj(id, 'bshc_string.remaining_time');
  if (!rt || rt.value === null || rt.value === undefined || rt.value === '') return 'Ingen körning';
  // "150:00" is minutes:seconds
  const mins = parseInt(String(rt.value).split(':')[0], 10);
  if (!isFinite(mins)) return 'Ingen körning';
  if (mins <= 0) return 'Färdig';
  const age = Date.now() - new Date(rt.lastUpdated).getTime();
  if (!isFinite(age) || age > FRESH_MS) return 'Vald, ej startad';
  return 'Klar ' + hhmm(new Date(Date.now() + mins * 60000));
}

// ---- cold storage -------------------------------------------------------
// Fridge at or above 7 C is a deviation; freezer warmer than -16 C is a
// deviation. -16 rather than -18 leaves room for the defrost cycle.
const COLD = [
  ['3753a84f-08e3-4bc3-a425-cfce430f2a8f', 'Kylskåp',       'fridge'],
  ['c0087978-e847-45ba-a6d9-b9f6923ff986', 'Kyl halv',      'fridge'],
  ['1a422bee-b496-416a-890e-29d47c4be9cf', 'Ölkyl',         'fridge'],
  ['df4dcf2d-d142-4d58-9f94-d171547328f6', 'Frys',          'freezer'],
  ['0e28a3d8-c82c-4385-9fc3-3ed0626f79ab', 'Frys halv',     'freezer'],
  ['592b5b19-eaba-4399-b415-1dd3242f6d7e', 'Frys stående',  'freezer'],
  ['b8612fd5-1ab1-4704-8b89-d26c1e44162a', 'Frys liggande', 'freezer'],
];
const dev = [];
for (const row of COLD) {
  const t = cap(row[0], 'measure_temperature');
  if (t === null) continue;
  const bad = row[2] === 'fridge' ? (t >= 7) : (t > -16);
  if (bad) dev.push({ name: row[1], temp: t + ' °C' });
}
const coldSummary = dev.length
  ? dev.length + ' avvikelse' + (dev.length > 1 ? 'r' : '')
  : 'Alla OK';

// ---- bottom rows --------------------------------------------------------
const namnsdag = [pick(0), pick(1)].filter(Boolean).join(' och ') || 'ingen';
const postDays = pick(2), postDate = pick(3);
let post;
if (!postDays && postDays !== '0') post = 'okänt';
else if (postDays === '0') post = 'idag';
else if (postDays === '1') post = 'imorgon';
else post = 'om ' + postDays + ' dagar';
if (post !== 'okänt' && postDate && postDays !== '0' && postDays !== '1') post += ' (' + postDate + ')';

// The trash app returns the word "ingenting" rather than an empty string when
// nothing is collected, so it has to be treated as "nothing" explicitly.
const none = s => !s || /^ingenting$/i.test(s);
const wToday = pick(4), wTomorrow = pick(5);
let sopor;
if (!none(wToday)) sopor = 'idag - ' + wToday;
else if (!none(wTomorrow)) sopor = 'imorgon - ' + wTomorrow;
else sopor = 'ingen hämtning';

const stamp = 'Uppd ' + hhmm(new Date());

// ---- build --------------------------------------------------------------
const t = [
  { text: [TITLE_X, 4, TITLE, HDR, BLACK] },
  { line: [5, LINE_TOP, 395, LINE_TOP, BLACK] },
  { text: [LL, 52, 'TEMPERATURER', F, BLACK] },
  { text: [RL, 52, 'VITVAROR', F, BLACK] },
  { line: [DIV, 46, DIV, 226, BLACK] },

  { text: [LL, 78,  'Altan', F, BLACK] },       { text: [LV, 78,  deg(cap(ALTAN,'measure_temperature')), F, BLACK] },
  { text: [LL, 102, 'Pool', F, BLACK] },        { text: [LV, 102, deg(cap(POOL,'measure_temperature')), F, BLACK] },
  { text: [LL, 126, 'VP Entré', F, BLACK] },    { text: [LV, 126, pump(VP_E), F, BLACK] },
  { text: [LL, 150, 'VP Gillest.', F, BLACK] }, { text: [LV, 150, pump(VP_G), F, BLACK] },
  { text: [LL, 174, 'Ute 24h', F, BLACK] },     { text: [LV, 174, outdoor, F, BLACK] },

  { text: [RL, 78,  'Tvätt', F, BLACK] },    { text: [RV, 78,  appliance(WASH), F, BLACK] },
  { text: [RL, 102, 'Tork', F, BLACK] },     { text: [RV, 102, appliance(DRY), F, BLACK] },
  { text: [RL, 126, 'Disk', F, BLACK] },     { text: [RV, 126, appliance(DISH), F, BLACK] },
  { text: [RL, 150, 'Kyl/frys', F, BLACK] }, { text: [RV, 150, coldSummary, F, dev.length ? RED : BLACK] },
];

// Deviations stay in the right column. Only three rows fit above the lower
// divider, so beyond that the last row becomes a count of what is not shown.
const shown = dev.length > DEV_MAX ? dev.slice(0, DEV_MAX - 1) : dev.slice(0, DEV_MAX);
shown.forEach((d, i) => {
  const y = DEV_Y0 + i * DEV_STEP;
  t.push({ text: [DEV_NAME, y, d.name, F, RED] });
  t.push({ text: [DEV_TEMP, y, d.temp, F, RED] });
});
if (dev.length > DEV_MAX) {
  const y = DEV_Y0 + (DEV_MAX - 1) * DEV_STEP;
  t.push({ text: [DEV_NAME, y, '+' + (dev.length - (DEV_MAX - 1)) + ' till', F, RED] });
}

t.push({ line: [5, LINE_BOT, 395, LINE_BOT, BLACK] });
t.push({ text: [LL, 248, 'Namnsdag: ' + namnsdag, F, BLACK] });
t.push({ text: [LL, 268, 'Post: ' + post, F, BLACK] });
t.push({ text: [LL, 288, 'Sopor: ' + sopor, F, BLACK] });
t.push({ text: [310, 288, stamp, F, BLACK] });

// The event-driven branch of the Flow reads this to enforce a cooldown, so the
// panel cannot be rewritten repeatedly by a burst of threshold crossings.
try { await global.set('vibble_last_write', Date.now()); } catch (err) { /* not fatal */ }

return JSON.stringify(t);
