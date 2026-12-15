// Builds the OpenEPaperLink JSON template for one of the "Status för Vibble"
// screens. Everything that needs computing is done here, because a static JSON
// template can only substitute tokens - it cannot branch, format times, or grow
// a variable number of rows.
//
// One script serves all four screens so the thresholds and the appliance rules
// cannot drift apart between copies. The first argument field picks the screen.
//
// Argument: nine fields separated by "|"
//   0 screen: "9" | "10" | "11" | "14"
//   1 namnsdag 1, 2 namnsdag 2, 3 dagar till post, 4 postdatum,
//   5 sopor idag (etikett), 6 sopor imorgon (etikett),
//   7 soluppgång, 8 solnedgång
// Fields 1-8 are only read by screens 9 and 14. The sun times come from
// [[homey:manager:cron|sunrise]] and |sunset, which Homey already delivers as
// local "HH:MM", so they need no timezone handling of their own.

const BLACK = 1, RED = 2;
const BIG = 'bahnschrift30', MID = 'bahnschrift20', F = 't0_14b_tf';

const A = (args[0] || '').split('|');
const pick = i => (A[i] || '').trim();
const SCREEN = pick(0) || '14';

// HomeyScript runs in UTC, so every clock time on a board has to be formatted in
// Homey's own timezone or it reads two hours early in the summer.
let TZ = 'Europe/Stockholm';
try {
  const info = await Homey.system.getInfo();
  if (info && info.timezone) TZ = info.timezone;
} catch (err) { /* keep the default */ }
const hhmm = d => d.toLocaleTimeString('sv-SE', {
  timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false,
});
const stamp = hhmm(new Date());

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
// Swedish uses a decimal comma. The boards were printing "15.6 °C" while the
// robot and energy boards printed "25,2 kWh", which looked like two systems.
const sv = v => String(v).replace('.', ',');
const deg = v => (v === null ? '-' : sv(v) + ' °C');
const pump = id => {
  const t = cap(id, 'target_temperature');
  const m = cap(id, 'thermostat_mode');
  if (t === null) return '-';
  return t + '° ' + (MODE[m] || m || '?');
};
// Both heat pumps report the room they sit in through measure_temperature, so
// the board can show what it is actually like next to the target.
const pumpDetail = id => {
  const now = cap(id, 'measure_temperature');
  const t = cap(id, 'target_temperature');
  const m = cap(id, 'thermostat_mode');
  if (t === null) return '-';
  const measured = (now === null) ? '?' : Math.round(now);
  return measured + '° nu, ' + t + '° ' + (MODE[m] || m || '?');
};

// ---- outdoor max/min over 24 h ------------------------------------------
// Three independent outdoor sources; the median of their maxima and of their
// minima, so one flaky sensor cannot skew the figure. Knolls grund is a sea buoy
// (water temperature) and the Trafikverket "Fjärryta" feed has been stuck at 0
// since 2024, so neither is used.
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

async function outdoorRange() {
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
  return { hi, lo };
}

// ---- appliances ---------------------------------------------------------
// Home Connect exposes no state capability here, only a remaining time and a
// progress string. Measured on a dryer mid-programme, progress froze at "0%" the
// moment the programme started while remaining_time counted down once a minute;
// a dishwasher that had only been selected still held a 21-hour-old
// remaining_time. So progress carries no information, and what separates running
// from selected is whether remaining_time is still being written.
const WASH = '1fd74279-7b1d-49fd-8844-5e4b7d6ba680';
const DRY  = 'd715027b-f2f4-4fdb-8067-2a70e17b28c8';
const DISH = 'ba61b0a6-8bb6-44f3-8d5a-530e1346660c';
const APPLIANCES = [[WASH, 'Tvätt'], [DRY, 'Tork'], [DISH, 'Disk']];

// A running machine writes remaining_time about once a minute, so anything this
// old means the value is a leftover from a selection that was never started.
const FRESH_MS = 20 * 60 * 1000;

// ==== BEGIN vitvara-klar (delad kod - se docs/vitvara-klar.snippet.js) ====
// The state the boards used to miss entirely: finished, but nobody has taken
// the laundry out.
//
// Home Connect clears remaining_time to **null** when a programme ends; it
// never writes "0:00". The old code tested for null first and only then for
// `mins <= 0`, so the 'Färdig' branch was dead code that could not be reached,
// and every finished machine fell through to "Ingen körning". Measured on
// 2026-11-21: the dryer's remaining_time went null at 15:40:49 local and stayed
// null, and the panel - redrawn in that same minute - printed "Ingen körning".
//
// How "finished but not emptied" is detected, having read what these three
// actually expose rather than assuming a category:
//
//   - no programme-state capability exists on any of them. The capability list
//     is alarm_contact, bshc_string.remaining_time, bshc_string.progress and
//     remote_control_*, and progress is useless (it freezes at "0%" for the
//     whole run).
//   - power is not available either. The energy_power insight log is empty for
//     all three and energy_value_constant is 0, so they report no consumption
//     at all. Anything derived from watts is out.
//   - what is left is the door. Homey's alarm_contact carries it, true being
//     open. Confirmed against Insights: the washer finished at 12:45:11 and its
//     door opened at 12:45:50; the dryer's door opened 12:46:19 and shut
//     12:46:45 as the load went in.
//
// So: remaining_time has stopped counting down, and no door event has been
// recorded since it stopped.
const DONE_KEY = 'vitvaror_klara';
// A null remaining_time older than this is treated as an idle machine rather
// than a finished one, so a value left over from an app reinstall cannot make
// the board announce a wash that happened in another month. Once a finish is
// recorded it is kept regardless of age - a machine nobody has opened in two
// days is still unemptied, and that is worth saying.
const DONE_SEED_MS = 24 * 60 * 60 * 1000;

// ---- the oven -----------------------------------------------------------
// The oven is an AEG/Electrolux appliance, not a Home Connect one, and the rule
// above does not transfer. What it actually reports, read on 2026-11-28:
//
//   measure_applianceState  a HUMANISED string: "Ready To Start", not
//                           READY_TO_START. The applianceState_is condition
//                           card carries the real enum - ALARM, DELAYED_START,
//                           END_OF_CYCLE, IDLE, OFF, PAUSED, READY_TO_START,
//                           RUNNING - so the capability value is normalised
//                           back before it is compared.
//   measure_temperature     the real cavity temperature, with a floor: it never
//                           reports below 30 °C.
//   measure_doorState       "Open"/"Closed", and NOT usable. It is polled from
//                           the cloud, and an oven door is opened and shut
//                           between two polls. Measured: the bake on 25 Nov ran
//                           from 17:00 (152 °C) to about 17:48 and doorState
//                           never updated once - its last change was the day
//                           before. The door test that carries the washing
//                           machines is structurally wrong here, not merely
//                           unreliable.
//   onoff                   does NOT mean "the oven is on". It sits true at
//                           rest and dips to false in short bursts; it is true
//                           right now, three days after the last bake.
//
// So the signal is END_OF_CYCLE, the manufacturer's own "the programme ended
// and is waiting". The oven leaves that state by itself as soon as anyone
// touches it, so no door test is needed: the state IS "finished and unhandled".
//
// Temperature is deliberately NOT part of the detection. Measured cooling after
// 150 °C: 17:00 152, 18:00 98, 19:00 56, 20:00 34, 21:00 30. Three hours to
// room temperature would flag every single bake for three hours even when the
// food came out at once. It rides along in the message instead, where it tells
// you something.
const OVEN = '3ee3e950-f613-4e83-ae02-40c0c67d8e0f';

// APPLIANCES is the three Home Connect machines, which is what Display 11
// draws. ALL_APPLIANCES adds the oven and is what Display 14, the state and the
// reminder use. The split is a layout fact, not a second rule - both lists go
// through the same functions below.
//
// An earlier note here claimed a fourth row "does not fit" on Display 14. That
// was wrong, and inherited from the small panels where it is true. Measured on
// Display 14's own framebuffer: the right column's ink ended at y=152 and the
// rule sits at y=232, so there were 79 px standing empty. They are not unused -
// they are RESERVED for the cold-storage rows at 174/194/214, which only appear
// when something is out of bounds. With everything OK the column looks empty,
// which is exactly what the photo showed.
//
// Keeping the 24 px pitch and adding a row would push the last cold row to
// y=238, past the rule. Dropping the pitch to 20 - the pitch the bottom section
// of this same panel has always used, measured rows 237-250, 257-270, 277-290
// with 6 px of white between - fits four appliances plus Kyl/frys at
// 78/98/118/138/158 and still leaves all three cold rows at 178/198/218, ending
// 11 px clear of the rule. Nothing is given up.
//
// Display 11 genuinely has no room: 168 px tall, rows at 38/60/82, Kyl/frys at
// 104 and the two alarm rows at 126 and 148. A fourth appliance row would push
// the last alarm row to 170, off the panel. It keeps three.
const ALL_APPLIANCES = APPLIANCES.concat([[OVEN, 'Ugn']]);

// "Ready To Start" -> "READY_TO_START". Tolerates the raw form unchanged, so it
// keeps working if the app ever stops humanising.
const enumv = v => String(v === null || v === undefined ? '' : v)
  .trim().toUpperCase().replace(/\s+/g, '_');

// MEASURED 2026-11-28, through a full bake: this oven does NOT pass through
// END_OF_CYCLE. The logger sampled at 18:27:00 and still saw RUNNING with
// timeToEnd 2; the app wrote READY_TO_START 35 seconds later. For END_OF_CYCLE
// to have existed and been overwritten in that gap the Electrolux app would
// have had to poll the cloud twice in 35 seconds, and it polls about every two
// minutes - visible in runningTime climbing in steps of two all through the
// log. The bake on 25 Nov ended the same way. See docs/ugnslogg-2026-11-28.md.
//
// So the row must NOT be built on that state. What is left, and what actually
// works:
//
//   RUNNING          with timeToEnd > 0 -> "Körs, klar HH:MM"
//                    with timeToEnd = 0 -> "Körs". timeToEnd is not broken: it
//                    is 0 when no timer is set and counts minutes down when one
//                    is, measured on the same bake.
//   READY_TO_START   a programme selected but not started, which is what the
//                    washing machines call "Vald, ej startad".
//   PAUSED           the only appliance in the house that can report a pause.
//   DELAYED_START, ALARM, IDLE, OFF  as they come.
//
// The END_OF_CYCLE branch is kept because it costs nothing and would be right
// if another oven, or a firmware update, ever did produce it. It is not what
// keeps the row alive.
//
// There is no "handled" signal at all. Measured at 19:08 with every tray out:
// READY_TO_START, runningTime 0, timeToEnd 0, cyclePhase None - byte for byte
// the same reading as the idle hour before the bake started.
function ovenState(store) {
  const st = capObj(OVEN, 'measure_applianceState');
  if (!st) return { kind: 'ingen' };
  const s = enumv(st.value);

  if (s === 'RUNNING') {
    const tte = capObj(OVEN, 'measure_timeToEnd');
    const m = (tte && typeof tte.value === 'number') ? tte.value : 0;
    return (m > 0) ? { kind: 'kor', done: Date.now() + m * 60000 } : { kind: 'kor' };
  }
  if (s === 'PAUSED') return { kind: 'pausad' };
  if (s === 'DELAYED_START') return { kind: 'senare' };
  if (s === 'ALARM') return { kind: 'larm' };
  if (s === 'READY_TO_START') return { kind: 'vald' };
  if (s !== 'END_OF_CYCLE') return { kind: 'ingen' };   // IDLE, OFF, okänt

  const seen = st.lastUpdated ? new Date(st.lastUpdated).getTime() : NaN;
  const kept = store[OVEN] && isFinite(store[OVEN].at) ? store[OVEN].at : null;
  const at = kept !== null ? kept : (isFinite(seen) ? seen : null);
  if (at === null) return { kind: 'ingen' };

  // Only worth saying when it is still meaningfully warm; 30 is the floor.
  const t = capObj(OVEN, 'measure_temperature');
  const grader = (t && typeof t.value === 'number' && t.value > 40) ? Math.round(t.value) : null;
  return { kind: 'klar', at, grader };
}

// Reads the persisted finish times. The device does not remember when its
// programme ended: remaining_time's lastUpdated is that moment, but it is lost
// if the Home Connect app rewrites the value or restarts, so the moment is
// copied into the global store the first time it is seen and read back from
// there afterwards. Same store the LED signature lives in.
async function doneStore() {
  try {
    const v = await global.get(DONE_KEY);
    return (v && typeof v === 'object') ? v : {};
  } catch (err) {
    return {};
  }
}

// One appliance, resolved against the store. Returns the state and, when it is
// 'klar', the moment the programme actually finished.
function applianceState(id, store) {
  const rt = capObj(id, 'bshc_string.remaining_time');
  const door = capObj(id, 'alarm_contact');
  const raw = rt ? rt.value : null;
  const rtAt = (rt && rt.lastUpdated) ? new Date(rt.lastUpdated).getTime() : NaN;
  const doorAt = (door && door.lastUpdated) ? new Date(door.lastUpdated).getTime() : NaN;
  const has = !(raw === null || raw === undefined || raw === '');
  // "150:00" is minutes:seconds
  const mins = has ? parseInt(String(raw).split(':')[0], 10) : NaN;

  if (has && isFinite(mins) && mins > 0) {
    const age = Date.now() - rtAt;
    if (!isFinite(age) || age > FRESH_MS) return { kind: 'vald' };
    return { kind: 'kor', done: Date.now() + mins * 60000 };
  }

  // Not counting down. Either it never ran, or it has finished.
  const kept = store[id] && isFinite(store[id].at) ? store[id].at : null;
  let at = kept;
  if (at === null && isFinite(rtAt) && (Date.now() - rtAt) <= DONE_SEED_MS) at = rtAt;
  if (at === null) return { kind: 'ingen' };

  // Any door event after the finish means somebody has been at the machine.
  // Strictly after: opening the door is usually what *aborts* a programme, so a
  // door event a second earlier is the cause of the stop, not a response to it.
  if (isFinite(doorAt) && doorAt > at) return { kind: 'ingen', handled: at };

  return { kind: 'klar', at };
}

// All three at once, with the store brought up to date in a single write.
// Publishes two plain tags alongside it so a reminder Flow can read exactly
// what the board drew instead of re-deriving the rule and drifting away from
// it, the way the Display 11 lamp drifted from the panel on 31 August.
async function applianceStates() {
  const store = await doneStore();
  const next = {};
  const out = {};
  const waiting = [];
  // ALL_APPLIANCES, not APPLIANCES: the oven is in the state even though it has
  // no row on either panel. The two kinds are read by different rules because
  // they report different things, but both end up in one store and one answer.
  for (const [id, name] of ALL_APPLIANCES) {
    const st = (id === OVEN) ? ovenState(store) : applianceState(id, store);
    out[id] = st;
    if (st.kind === 'klar') {
      next[id] = { at: st.at, name };
      if (st.grader !== null && st.grader !== undefined) next[id].grader = st.grader;
      waiting.push({ name, at: st.at });
    }
  }
  try {
    await global.set(DONE_KEY, next);
    await global.set('vitvaror_oklara', waiting.map(w => w.name).sort().join(','));
    const oldest = waiting.length ? Math.min(...waiting.map(w => w.at)) : 0;
    await global.set('vitvaror_oklara_minuter',
      oldest ? Math.floor((Date.now() - oldest) / 60000) : 0);
  } catch (err) { /* not fatal, the boards still draw */ }
  return out;
}

// Every state leads with a different word, so a row can be read from its first
// word alone: Ingen / Vald / Körs / Färdig.
//
// The old wording was ambiguous in exactly one place: "Klar 12:23" meant "will
// be done at", while the finished state means "was done at". Now "klar" only
// ever appears inside "Körs, klar 12:23", where "Körs," in front makes it
// unmistakably a forecast, and the finished row leads with "Färdig".
//
// `long` picks the variant by the room the panel has. Widths measured on the
// real panels, not counted from characters - Display 14's value column is 144 px
// and Display 11's is 274:
//   "Ingen körning"       94 px / 120 px  (measured)
//   "Vald, ej startad"   102 px / 135 px  (measured)
//   "Slutförd 15:40, ta ur"  136 px       (measured, the old finished wording)
// "Färdig" is two characters shorter than "Slutförd", so the finished row can
// only get narrower; "Körs, klar HH:MM" is measured on the glass after this
// goes out rather than asserted here.
function applianceText(id, states, long) {
  const st = states[id] || { kind: 'ingen' };
  if (st.kind === 'kor') {
    return st.done ? 'Körs, klar ' + hhmm(new Date(st.done)) : 'Körs';
  }
  if (st.kind === 'vald') return 'Vald, ej startad';
  if (st.kind === 'klar') {
    return 'Färdig ' + hhmm(new Date(st.at)) + (long ? ', ska hanteras' : ', ta ur');
  }
  // Only the oven reaches these. The three Home Connect machines expose no
  // state field at all - checked across their capabilities, their own flow
  // cards and the app's cards - so a pause is not observable for them and the
  // word is deliberately not shown for Tvätt, Tork or Disk.
  if (st.kind === 'pausad') return 'Pausad';
  if (st.kind === 'senare') return 'Startar senare';
  if (st.kind === 'larm') return 'Larm';
  return 'Ingen körning';
}
// ==== END vitvara-klar ====

const APP_STATES = await applianceStates();
const appliance = (id, long) => applianceText(id, APP_STATES, long);

// ---- cold storage -------------------------------------------------------
// These now match the alarm Flow exactly, so the board and the notification can
// never disagree about what counts as wrong. They used to be tighter - fridge
// >= 7, freezer > -16 - which meant the panel called things deviations that
// never produced an alarm.
//
// Two levels. The warning level is what makes a row red and counts towards the
// deviation total; the critical level additionally marks the name with "!" and
// sorts it to the top, so that when the list is truncated the worst survive.
// The summary text is deliberately left as a plain count: on Display 14 the
// summary column is 143 px, and "2 avvikelser, 1 kritisk" needs 168 px in
// t0_14b_tf. The "!" carries the severity instead, in the space that exists.
// The devices, the limits and coldLevel() all come from the shared block below,
// which is byte-identical here, in the alarm script and in the change gate.
// Nothing outside that block may carry a threshold of its own: that is exactly
// what let the gate drift to 7 and -16 while the board rendered 10 and -12.
// ==== BEGIN cold-limits (delad kod - se docs/cold-limits.snippet.js) ====
// The seven units, in one place. It used to be three copies, which is why
// repointing the freezer sensor in September had to touch three scripts.
const COLD = [
  ['3753a84f-08e3-4bc3-a425-cfce430f2a8f', 'Kylskåp', 'fridge'],
  ['c0087978-e847-45ba-a6d9-b9f6923ff986', 'Kyl halv', 'fridge'],
  ['1a422bee-b496-416a-890e-29d47c4be9cf', 'Ölkyl', 'fridge'],
  // Re-added under the Shelly Control app on 2026-09-06; same physical sensor,
  // same MAC 7C:C6:B6:74:D4:6D, new device id. The old one is the Legacy entry.
  ['fdf3a2bd-8c82-4a00-ba60-8b1752f16b4d', 'Frys', 'freezer'],
  ['0e28a3d8-c82c-4385-9fc3-3ed0626f79ab', 'Frys halv', 'freezer'],
  ['592b5b19-eaba-4399-b415-1dd3242f6d7e', 'Frys stående', 'freezer'],
  ['b8612fd5-1ab1-4704-8b89-d26c1e44162a', 'Frys liggande', 'freezer'],
];

// The six limits live in Logic variables so the board, the alarm and the change
// gate move together and cannot drift apart. The numbers here are a fallback for
// a renamed or deleted variable and nothing else. Using one is logged loudly:
// a silent fallback is how the copies drifted apart in the first place.
const COLD_FALLBACK = {
  fridge: { warn: 10, crit: 12, low: 1 },
  freezer: { warn: -12, crit: -6, low: -31 },
};
const COLD_VARS = {
  fridge: { warn: 'Kyl larm hög', crit: 'Kyl larm kritisk', low: 'Kyl larm låg' },
  freezer: { warn: 'Frys larm hög', crit: 'Frys larm kritisk', low: 'Frys larm låg' },
};
const COLD_LIMITS = JSON.parse(JSON.stringify(COLD_FALLBACK));
const COLD_FALLBACK_USED = [];
try {
  const byName = new Map(Object.values(await Homey.logic.getVariables()).map((v) => [v.name, v]));
  for (const kind of Object.keys(COLD_VARS)) {
    for (const key of Object.keys(COLD_VARS[kind])) {
      const varName = COLD_VARS[kind][key];
      const v = byName.get(varName);
      if (v && typeof v.value === 'number') COLD_LIMITS[kind][key] = v.value;
      else COLD_FALLBACK_USED.push(`${varName} ${v ? `= ${JSON.stringify(v.value)} (inte ett tal)` : 'saknas'}, anvander ${COLD_FALLBACK[kind][key]}`);
    }
  }
} catch (err) {
  COLD_FALLBACK_USED.push(`kunde inte lasa Logic-variablerna (${err.message}), anvander alla sex inbyggda varden`);
}
if (COLD_FALLBACK_USED.length) {
  console.log(`VARNING kyl/frys-trosklar: fallback for ${COLD_FALLBACK_USED.length} av 6 - ${COLD_FALLBACK_USED.join('; ')}`);
}

// The one place a temperature is turned into a level. `slack` widens the band
// while a unit is already alarming - the alarm passes its hysteresis here, the
// board and the gate pass nothing.
function coldLevel(kind, t, slack) {
  const L = COLD_LIMITS[kind];
  const d = slack || 0;
  if (t > L.crit - d) return 'krit';
  if (t > L.warn - d) return 'varn';
  if (L.low !== null && t < L.low + d) return 'lag';
  return null;
}
// ==== END cold-limits ====

function coldDeviations() {
  const dev = [];
  for (const row of COLD) {
    const t = cap(row[0], 'measure_temperature');
    if (t === null) continue;
    const level = coldLevel(row[2], t);
    if (!level) continue;
    dev.push({
      // The "!" is what distinguishes critical from warning on the panel.
      name: (level === 'krit' ? '!' : '') + row[1],
      temp: sv(t) + ' °C',
      level,
    });
  }
  // Critical first, so truncating the list keeps the ones that matter.
  const rank = { krit: 0, varn: 1, lag: 2 };
  dev.sort((a, b) => rank[a.level] - rank[b.level]);
  return dev;
}
const coldSummary = n => (n ? n + ' avvikelse' + (n > 1 ? 'r' : '') : 'Alla OK');

// ---- general information ------------------------------------------------
// ---- refuse collection --------------------------------------------------
// The trash app's own Flow card only answers today, tomorrow and the day after,
// which is why the board used to say nothing but "ingen hämtning" for weeks at a
// time. The schedule itself is fully specified in the app's settings, so the
// next date is computed from that instead and the two action cards it needed are
// gone.
//
// Two four-compartment bins, each holding two fractions on its own cycle:
//   Fyrfack 1  kompost + restavfall   every 2 weeks from 2026-05-04, Mondays
//   Fyrfack 2  plast + kartong        every 4 weeks from 2026-05-11, Mondays
// They never fall on the same day, but if they ever did they are listed as one.
const BINS = [
  { name: 'fyrfack 1', types: ['GFT', 'REST'] },
  { name: 'fyrfack 2', types: ['PLASTIC', 'PAPIER'] },
];

async function nextCollection() {
  let manual;
  try {
    const s = await Homey.apps.getAppSettings({ id: 'com.trashchecker' });
    manual = s && s.manualEntryData;
  } catch (err) {
    return null;
  }
  if (!manual) return null;

  const midnight = new Date(new Date().toLocaleString('en-US', { timeZone: TZ }));
  midnight.setHours(0, 0, 0, 0);

  const nextFor = (type) => {
    const e = manual[type];
    if (!e || e.option === '-1' || !e.startdate) return null;
    const weeks = Number(e.option);
    if (!isFinite(weeks) || weeks <= 0) return null;
    const start = new Date(`${e.startdate}T00:00:00`);
    if (Number.isNaN(start.getTime())) return null;
    const step = weeks * 7 * 86400000;
    if (start >= midnight) return start;
    return new Date(start.getTime() + Math.ceil((midnight - start) / step) * step);
  };

  const due = [];
  for (const b of BINS) {
    const dates = b.types.map(nextFor).filter(Boolean).sort((a, z) => a - z);
    if (dates.length) due.push({ name: b.name, at: dates[0] });
  }
  if (!due.length) return null;

  due.sort((a, b) => a.at - b.at);
  const soonest = due[0].at.getTime();
  const together = due.filter((d) => d.at.getTime() === soonest);
  // "fyrfack 1 + 2" rather than repeating the word when they coincide.
  const label = together.length > 1
    ? `fyrfack ${together.map((d) => d.name.replace('fyrfack ', '')).join(' + ')}`
    : together[0].name;
  return { label, days: Math.round((soonest - midnight.getTime()) / 86400000) };
}

// One formatter for both the post row and the refuse row. They used to be
// written by two separate ladders and drifted into two different styles - the
// post said "om 2 dagar (2026-11-30)" while the refuse said "i övermorgon" for
// the same distance in time.
//
// The rule, digits first because the number of days is what you actually want
// to know, and then what goes in brackets:
//
//   0 days   "idag"      no bracket. "om 0 dagar" is not Swedish, and a weekday
//   1 day    "imorgon"   you already know adds nothing.
//   2-6      the weekday. Always inside the coming week, so it is unambiguous.
//   7+       the date. At exactly 7 days the weekday is today's own weekday, so
//            "om 7 dagar (lördag)" would not say which Saturday - which is why
//            the boundary sits at 7 and not at 8.
//
// The date is the full ISO form. It very nearly did not fit, and what made the
// room was shortening the row's own label rather than the date:
//
// Display 09's bottom rows are bahnschrift20 and measure 263 px for a
// 29-character line, i.e. about 9.1 px per character, against roughly 368 px of
// usable width. "Sopor: fyrfack 1 om 13 dagar (2026-12-11)" is 41 characters
// and lands at about 372 - over the edge. Dropping the redundant "Sopor: "
// prefix, since "Fyrfack 1" already says what the row is about, gives
// "Fyrfack 1 om 13 dagar (2026-12-11)" at 34 characters and about 308 px, with
// 60 px to spare. Even the never-yet-seen "Fyrfack 1 + 2" case fits at ~345.
// Display 14 has 301 px before "Uppd" on that row and the same line is ~236.
//
// That is why generalRows returns the refuse row with its label already in it,
// capitalised, and the two screens print it without a prefix of their own.
//
// sv-SE was checked on the Homey rather than assumed: weekday 'long' gives
// "måndag" and the plain date gives "2026-12-11".
const dagForm = (days, d) => {
  if (!isFinite(days) || days < 0) return null;
  if (days === 0) return 'idag';
  if (days === 1) return 'imorgon';
  const txt = 'om ' + days + ' dagar';
  if (!d || Number.isNaN(d.getTime())) return txt;
  const inom = days < 7
    ? d.toLocaleDateString('sv-SE', { timeZone: TZ, weekday: 'long' })
    : d.toLocaleDateString('sv-SE', { timeZone: TZ });
  return txt + ' (' + inom + ')';
};

// Midnight today in Homey's timezone, which is what "days from now" counts from.
function idagMidnatt() {
  const m = new Date(new Date().toLocaleString('en-US', { timeZone: TZ }));
  m.setHours(0, 0, 0, 0);
  return m;
}

async function generalRows() {
  const namnsdag = [pick(1), pick(2)].filter(Boolean).join(' och ') || 'ingen';

  // The post app hands over a day count and a date string; the date is only
  // needed from two days out, and is rebuilt from the count if it is missing.
  const postDays = Number(pick(3)), postDate = pick(4);
  let post = 'okänt';
  if (isFinite(postDays) && pick(3) !== '') {
    let d = postDate ? new Date(postDate + 'T12:00:00') : null;
    if (!d || Number.isNaN(d.getTime())) {
      d = idagMidnatt();
      d.setDate(d.getDate() + postDays);
      d.setHours(12, 0, 0, 0);
    }
    post = dagForm(postDays, d) || 'okänt';
  }

  const next = await nextCollection();
  let sopor = 'okänt';
  if (next) {
    const d = idagMidnatt();
    d.setDate(d.getDate() + next.days);
    d.setHours(12, 0, 0, 0);
    // The bin label leads the row and carries it, so it is capitalised and the
    // screens add no "Sopor:" of their own: "Fyrfack 1 om 2 dagar (måndag)".
    const namn = next.label.charAt(0).toUpperCase() + next.label.slice(1);
    sopor = namn + ' ' + dagForm(next.days, d);
  }

  return { namnsdag, post, sopor };
}

// ---- small-panel helpers (M3 2.9", 384 x 168 landscape) -----------------
// The buffer is stored portrait and rotatebuffer=3 makes the AP turn it, so the
// template itself is written in landscape.
// The two font families anchor differently, measured off real renders:
//   t0_14b_tf     y is the baseline, ink runs from y-11 to y-1
//   bahnschrift*  y is the top, ink runs downwards
// so anything set in t0_14b_tf needs y >= 12 or it is clipped by the top edge.
const S_W = 384;
const S_TITLE_Y = 2, S_RULE_Y = 26, S_STAMP_X = 340, S_STAMP_Y = 16;

// Screens whose body text is also bahnschrift20 need a bigger heading, or the
// title does not read as a title at all.
function smallHeader(title, font, ruleY) {
  const y = ruleY || S_RULE_Y;
  return [
    { text: [10, S_TITLE_Y, title, font || MID, BLACK] },
    { text: [S_STAMP_X, S_STAMP_Y, stamp, F, BLACK] },
    { line: [5, y, S_W - 5, y, BLACK] },
  ];
}

// ---- the four screens ---------------------------------------------------
let t;

if (SCREEN === '10') {
  // Two columns: what it is like outside on the left, what the heat pumps are
  // doing on the right. Set in bahnschrift20 rather than the small built-in
  // font, which the 384x168 panel has room for once the board is only about
  // temperatures.
  const { hi, lo } = await outdoorRange();
  const LL = 10, LV = 110, RL = 210;
  const DIV_X = 196;
  t = smallHeader('TEMPERATURER', BIG, 32);
  t.push({ line: [DIV_X, 38, DIV_X, 166, BLACK] });

  const left = [
    ['Altan', deg(cap(ALTAN, 'measure_temperature'))],
    ['Pool', deg(cap(POOL, 'measure_temperature'))],
    ['Ute max', hi === null ? '-' : deg(hi)],
    ['Ute min', lo === null ? '-' : deg(lo)],
  ];
  left.forEach((r, i) => {
    const y = 48 + i * 26;
    t.push({ text: [LL, y, r[0], MID, BLACK] });
    t.push({ text: [LV, y, r[1], MID, BLACK] });
  });

  const right = ['VP Entré', pumpDetail(VP_E), 'VP Gillest.', pumpDetail(VP_G)];
  right.forEach((s, i) => {
    t.push({ text: [RL, 48 + i * 26, s, MID, BLACK] });
  });

} else if (SCREEN === '11') {
  // Set in bahnschrift20 like the other boards. The appliance states are long
  // enough ("Vald, ej startad") that two columns would force abbreviating them,
  // so this one stays full width and gains height by tightening the row pitch.
  // Four fixed rows plus two for the alarm, which is the point of this screen.
  const LL = 10, LV = 110;
  const DEV_Y = [126, 148];
  const dev = coldDeviations();

  // Publish what this screen is about to draw. The lamp reads this rather than
  // re-reading the sensors, so it cannot contradict the panel the way it did on
  // 31 August, when an eleven minute old render still said "Alla OK" while the
  // lamp correctly flashed for a fridge at 7.8 C.
  try {
    await global.set('vibble_drawn_sig', dev.map(d => d.name).sort().join(','));
  } catch (err) { /* not fatal, the board still draws */ }
  t = smallHeader('VITVAROR', BIG, 30);
  APPLIANCES.forEach((a, i) => {
    const y = 38 + i * 22;
    t.push({ text: [LL, y, a[1], MID, BLACK] });
    // Display 11 has 270 px for the value against Display 14's 144, so it gets
    // the long wording. Same function, same rule - only the sentence differs.
    t.push({ text: [LV, y, appliance(a[0], true), MID, BLACK] });
  });
  t.push({ text: [LL, 104, 'Kyl/frys', MID, BLACK] });
  t.push({ text: [LV, 104, coldSummary(dev.length), MID, dev.length ? RED : BLACK] });

  // One or two offenders get a line each with their temperature. Beyond that
  // there is no room for the degrees, so the names are packed across the same
  // two lines instead: which appliance is wrong matters more than by how much,
  // and the summary row above already gives the count.
  if (dev.length <= DEV_Y.length) {
    dev.forEach((d, i) => {
      t.push({ text: [20, DEV_Y[i], d.name, MID, RED] });
      t.push({ text: [210, DEV_Y[i], d.temp, MID, RED] });
    });
  } else {
    // Measured: 37 characters of these names come to 331 px, so roughly 9 px
    // per character once the capitals are counted. From x=20 to the right edge
    // there are 359 px, which is 38 characters with a little to spare.
    const PER_LINE = 38;
    const lines = [];
    let line = '';
    let left = 0;
    dev.forEach((d, i) => {
      const piece = d.name + (i < dev.length - 1 ? ',' : '');
      const candidate = line ? line + ' ' + piece : piece;
      if (candidate.length <= PER_LINE) {
        line = candidate;
      } else if (lines.length < DEV_Y.length - 1) {
        lines.push(line);
        line = piece;
      } else {
        left += 1;
      }
    });
    if (line) lines.push(line);
    if (left) {
      const tail = ' +' + left + ' till';
      const last = lines.length - 1;
      lines[last] = lines[last].slice(0, PER_LINE - tail.length) + tail;
    }
    lines.slice(0, DEV_Y.length).forEach((s, i) => {
      t.push({ text: [20, DEV_Y[i], s, MID, RED] });
    });
  }

} else if (SCREEN === '9') {
  // general information, three lines only, so they can be set larger
  const g = await generalRows();
  const sunrise = pick(7), sunset = pick(8);
  // a plain hyphen, because t0_14b_tf and bahnschrift have no en dash glyph
  const sun = (sunrise && sunset) ? sunrise + ' - ' + sunset : 'okänt';
  t = smallHeader('IDAG', BIG, 38);
  t.push({ text: [10, 48, 'Namnsdag: ' + g.namnsdag, MID, BLACK] });
  t.push({ text: [10, 78, 'Post: ' + g.post, MID, BLACK] });
  t.push({ text: [10, 108, g.sopor, MID, BLACK] });
  t.push({ text: [10, 138, 'Sol: ' + sun, MID, BLACK] });

} else {
  // the 400 x 300 summary board, unchanged
  const LL = 10, LV = 100, DIV = 178, RL = 188, RV = 252;
  // The right column carries one row more than the left since the oven joined
  // it, so it runs at a 20 px pitch while the left stays at 24. The numbers
  // behind that are measured, and written out by ALL_APPLIANCES above.
  const RSTEP = 20, RY0 = 78;
  const KYL_Y = RY0 + ALL_APPLIANCES.length * RSTEP;          // 158
  const DEV_NAME = RL, DEV_TEMP = 300, DEV_Y0 = KYL_Y + RSTEP, DEV_STEP = 20, DEV_MAX = 3;
  // The heading is the date, so its width changes daily and the centring cannot
  // stay a hard-coded 88. These are bahnschrift30's own advance widths, read out
  // of the AP's /fonts/bahnschrift30.vlw (fetch it with /edit?download=, a plain
  // GET on the path 404s). The font carries no U+0020 glyph at all; 7 px is what
  // the renderer actually steps for a space, solved by measuring the old heading
  // on the panel. The table covers every character the date can produce - all 7
  // weekdays, all 12 months, days 1-31 - and all 2604 combinations were checked
  // against the font, so nothing falls through to the default.
  const W30 = {
    ' ': 7, 'i': 8, 'j': 8, 'l': 9, '1': 10, 'f': 10, 't': 10, 'r': 13, 'T': 14,
    '6': 15, '7': 15, '9': 15, 'c': 15, 'v': 15,
    '2': 16, '3': 16, '5': 16, 'a': 16, 'b': 16, 'd': 16, 'e': 16, 'g': 16,
    'k': 16, 'o': 16, 'p': 16, 's': 16, 'å': 16, 'ö': 16,
    '0': 17, '4': 17, '8': 17, 'F': 17, 'L': 17, 'n': 17, 'u': 17,
    'S': 18, 'O': 19, 'M': 23, 'm': 26,
  };
  const w30 = s => [...s].reduce((w, ch) => w + (W30[ch] === undefined ? 16 : W30[ch]), 0);
  // sv-SE gives "lördag 5 september"; only the weekday's first letter is raised.
  // That keeps every diacritic lowercase, which matters: bahnschrift30 renders
  // å ä ö correctly, and no Swedish weekday or month name starts with one.
  const dateStr = new Date().toLocaleDateString('sv-SE', {
    timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long',
  });
  const TITLE = dateStr.charAt(0).toUpperCase() + dateStr.slice(1);
  const TITLE_X = Math.max(0, Math.round((400 - w30(TITLE)) / 2));
  const LINE_TOP = 38, LINE_BOT = 232;
  const { hi, lo } = await outdoorRange();
  const outdoor = (hi === null || lo === null) ? '-' : `${sv(hi)}/${sv(lo)}`;
  const dev = coldDeviations();
  const g = await generalRows();

  // y=7, not the old 4. bahnschrift30 puts the baseline at y+21 and draws each
  // glyph up from there by its own topExtent, so anything taller than a capital
  // reaches ABOVE y: 'å' has topExtent 25, i.e. its ring starts at y-4. At y=4
  // that ring lands on row 0, hard against the panel edge - every Monday, and
  // only on Mondays. Measured, not assumed: on the glyph probe 'Ö' (topExtent
  // 26) began exactly 5 px above 'D' in the same string, matching this model.
  // y=7 puts the worst case ('å' ring) at row 3 and the deepest descender
  // ('g', 'j') at row 33, five clear of the rule at 38.
  t = [
    { text: [TITLE_X, 7, TITLE, BIG, BLACK] },
    { line: [5, LINE_TOP, 395, LINE_TOP, BLACK] },
    { text: [LL, 52, 'TEMPERATURER', F, BLACK] },
    { text: [RL, 52, 'VITVAROR', F, BLACK] },
    { line: [DIV, 46, DIV, 226, BLACK] },

    { text: [LL, 78,  'Altan', F, BLACK] },       { text: [LV, 78,  deg(cap(ALTAN,'measure_temperature')), F, BLACK] },
    { text: [LL, 102, 'Pool', F, BLACK] },        { text: [LV, 102, deg(cap(POOL,'measure_temperature')), F, BLACK] },
    { text: [LL, 126, 'VP Entré', F, BLACK] },    { text: [LV, 126, pump(VP_E), F, BLACK] },
    { text: [LL, 150, 'VP Gillest.', F, BLACK] }, { text: [LV, 150, pump(VP_G), F, BLACK] },
    { text: [LL, 174, 'Ute 24h', F, BLACK] },     { text: [LV, 174, outdoor, F, BLACK] },

  ];

  // Four appliance rows, the oven last, then cold storage. Driven off
  // ALL_APPLIANCES so the row list and the state cannot disagree about which
  // machines exist.
  ALL_APPLIANCES.forEach((a, i) => {
    const y = RY0 + i * RSTEP;
    t.push({ text: [RL, y, a[1], F, BLACK] });
    t.push({ text: [RV, y, appliance(a[0]), F, BLACK] });
  });
  t.push({ text: [RL, KYL_Y, 'Kyl/frys', F, BLACK] });
  t.push({ text: [RV, KYL_Y, coldSummary(dev.length), F, dev.length ? RED : BLACK] });

  const shown = dev.length > DEV_MAX ? dev.slice(0, DEV_MAX - 1) : dev.slice(0, DEV_MAX);
  shown.forEach((d, i) => {
    const y = DEV_Y0 + i * DEV_STEP;
    t.push({ text: [DEV_NAME, y, d.name, F, RED] });
    t.push({ text: [DEV_TEMP, y, d.temp, F, RED] });
  });
  if (dev.length > DEV_MAX) {
    t.push({ text: [DEV_NAME, DEV_Y0 + (DEV_MAX - 1) * DEV_STEP, '+' + (dev.length - (DEV_MAX - 1)) + ' till', F, RED] });
  }

  t.push({ line: [5, LINE_BOT, 395, LINE_BOT, BLACK] });
  t.push({ text: [LL, 248, 'Namnsdag: ' + g.namnsdag, F, BLACK] });
  t.push({ text: [LL, 268, 'Post: ' + g.post, F, BLACK] });
  t.push({ text: [LL, 288, g.sopor, F, BLACK] });
  t.push({ text: [310, 288, 'Uppd ' + stamp, F, BLACK] });
}

// The event-driven branch of the Flow reads this to enforce a cooldown, so the
// panel cannot be rewritten repeatedly by a burst of threshold crossings.
try { await global.set('vibble_last_write', Date.now()); } catch (err) { /* not fatal */ }

return JSON.stringify(t);
