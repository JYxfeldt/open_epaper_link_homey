// Builds the OpenEPaperLink JSON template for the robot board on Display 08.
//
// Layout E, chosen after rendering five candidates on the real panel: three
// columns, each with the name on top, one key figure large, and the state in
// smaller text underneath where a long word can wrap without hurting.
//
// Geometry is measured, not estimated. On this panel (M3 2.9", 384x168 logical)
// bahnschrift30 runs about 14.8 px per character and bahnschrift20 about 9.2, so
// a 124 px column holds roughly 8 and 13 characters respectively. fit() enforces
// that, because a string that overruns is drawn straight through the divider.

const HUBERT = '99145c41-e510-4b2a-89dc-856a5540a29e';
const OLOF = '9ebb82a9-7267-422e-ab4c-356c3586c301';
const CHARGER = 'cd7433d7-d8ca-4f68-aa8d-81d4cae72e76';
const VAC_DATE_VAR = 'Senaste dammsugning övervåning';

const BLACK = 1, RED = 2;
const BIG = 'bahnschrift30', MID = 'bahnschrift20', SMALL = 't0_14b_tf';
const COL_X = [4, 132, 260];
const MAX_BIG = 8, MAX_MID = 12;

// HomeyScript runs in UTC; clock times must be formatted in Homey's timezone.
let TZ = 'Europe/Stockholm';
try {
  const info = await Homey.system.getInfo();
  if (info && info.timezone) TZ = info.timezone;
} catch (err) { /* keep the default */ }
const hhmm = (d) => d.toLocaleTimeString('sv-SE', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
const ymd = (d) => d.toLocaleDateString('sv-SE', { timeZone: TZ });

const devices = await Homey.devices.getDevices();
const capObj = (id, c) => {
  const d = devices[id];
  if (!d || !d.capabilitiesObj || !d.capabilitiesObj[c]) return null;
  return d.capabilitiesObj[c];
};
const cap = (id, c) => {
  const o = capObj(id, c);
  return o && o.value !== undefined ? o.value : null;
};
const fit = (s, n) => {
  const t = String(s == null ? '' : s);
  return t.length <= n ? t : t.slice(0, n);
};

// ---- Hubert (Husqvarna Automower) ---------------------------------------
// state and activity together say more than either alone: state PAUSED with
// activity NOT_APPLICABLE is a paused mower, state IN_OPERATION with activity
// MOWING is a mowing one.
const MOWER_BY_ACTIVITY = {
  MOWING: 'Klipper',
  GOING_HOME: 'På väg hem',
  CHARGING: 'Laddar',
  LEAVING: 'Lämnar bas',
  PARKED_IN_CS: 'Parkerad',
  STOPPED_IN_GARDEN: 'Stannat ute',
};
const MOWER_BY_STATE = {
  PAUSED: 'Pausad',
  IN_OPERATION: 'Kör',
  WAIT_UPDATING: 'Uppdaterar',
  WAIT_POWER_UP: 'Startar',
  RESTRICTED: 'Vilar',
  OFF: 'Avstängd',
  STOPPED: 'Stoppad',
  ERROR: 'FEL',
  FATAL_ERROR: 'FEL',
  ERROR_AT_POWER_UP: 'FEL',
};

function hubert() {
  const state = cap(HUBERT, 'mower_state_capability');
  const activity = cap(HUBERT, 'mower_activity_capability');
  const batt = cap(HUBERT, 'mower_battery_capability');
  const err = cap(HUBERT, 'mower_errorcode_capability');
  const next = cap(HUBERT, 'mower_nextstart_capability');

  const hasError = ['ERROR', 'FATAL_ERROR', 'ERROR_AT_POWER_UP'].includes(state)
    || (err && err !== '---');
  const lowBattery = typeof batt === 'number' && batt < 20;

  let status = MOWER_BY_ACTIVITY[activity] || MOWER_BY_STATE[state] || 'Okänd';
  if (hasError) status = 'FEL';

  let det;
  if (hasError && err && err !== '---') det = fit(err, MAX_MID);
  else if (next && next !== '---') det = fit('nästa ' + next, MAX_MID);
  else det = 'ingen start';

  return {
    name: 'Hubert',
    hero: batt === null ? '-' : batt + ' %',
    status,
    det,
    red: hasError || lowBattery,
  };
}

// ---- Olof (Dreame) -------------------------------------------------------
// The driver exposes no battery capability, so the key figure is when he last
// ran, taken from the logic variable that "Starta Olof" already maintains.
const VAC_STATE = {
  0: 'Stoppad', 1: 'Kör', 2: 'Pausad', 3: 'FEL',
  64: 'Söker dock', 65: 'Laddar', 66: 'Dockad',
};
const VAC_ALARMS = [
  ['alarm_stuck', 'Fastnat'],
  ['alarm_lost', 'Vilse'],
  ['alarm_bin_full', 'Full påse'],
  ['alarm_bin_missing', 'Påse borta'],
  ['alarm_tank_empty', 'Tank tom'],
  ['alarm_tank_missing', 'Tank borta'],
  ['alarm_tank_open', 'Tanklucka'],
  ['alarm_cleaning_pad_missing', 'Dyna borta'],
];

async function lastVacuum() {
  try {
    const vars = await Homey.logic.getVariables();
    const v = Object.values(vars).find((x) => x.name === VAC_DATE_VAR);
    if (!v || !v.value) return '-';
    const today = ymd(new Date());
    const yesterday = ymd(new Date(Date.now() - 86400000));
    if (v.value === today) return 'idag';
    if (v.value === yesterday) return 'igår';
    const parts = String(v.value).split('-');
    if (parts.length === 3) return Number(parts[2]) + '/' + Number(parts[1]);
    return fit(v.value, MAX_BIG);
  } catch (err) {
    return '-';
  }
}

async function olof() {
  const state = String(cap(OLOF, 'operational_state'));
  const alarm = VAC_ALARMS.find(([c]) => cap(OLOF, c) === true);
  const isError = state === '3' || Boolean(alarm);
  return {
    name: 'Olof',
    hero: await lastVacuum(),
    status: alarm ? alarm[1] : (VAC_STATE[state] || 'Okänd'),
    det: 'senast',
    red: isError,
  };
}

// ---- The car charger (Easee) --------------------------------------------
// kWh rather than kW: the board updates rarely, so an instantaneous power
// reading says little while accumulated energy stays meaningful for hours.
const CHARGER_STATE = {
  0: 'Offline', 1: 'Standby', 2: 'Pausad', 3: 'Laddar',
  4: 'Klar', 5: 'FEL', 6: 'Ansluten',
  offline: 'Offline', standby: 'Standby', paused: 'Pausad', charging: 'Laddar',
  completed: 'Klar', error: 'FEL', car_connected: 'Ansluten',
};

function charger() {
  const raw = cap(CHARGER, 'charger_status');
  const key = String(raw == null ? '' : raw).toLowerCase().replace(/\s+/g, '_');
  const status = CHARGER_STATE[key] || CHARGER_STATE[raw] || fit(raw || 'Okänd', MAX_MID);
  const kwh = cap(CHARGER, 'meter_power.lastCharge');
  const charging = cap(CHARGER, 'evcharger_charging') === true || status === 'Laddar';
  const amps = cap(CHARGER, 'target_charger_current');

  return {
    name: 'Laddare',
    hero: kwh === null ? '-' : String(Math.round(kwh * 10) / 10).replace('.', ',') + ' kWh',
    status,
    det: charging && amps !== null ? amps + ' A' : 'senast',
    red: status === 'FEL' || status === 'Offline',
  };
}

// ---- draw ----------------------------------------------------------------
const cols = [hubert(), await olof(), charger()];

const t = [
  { text: [10, 2, 'ROBOTAR', BIG, BLACK] },
  { text: [330, 16, hhmm(new Date()), SMALL, BLACK] },
  { line: [5, 30, 379, 30, BLACK] },
  { line: [128, 34, 128, 162, BLACK] },
  { line: [256, 34, 256, 162, BLACK] },
];

cols.forEach((c, i) => {
  const x = COL_X[i];
  const colour = c.red ? RED : BLACK;
  t.push({ text: [x, 36, fit(c.name, MAX_MID), MID, colour] });
  t.push({ text: [x, 58, fit(c.hero, MAX_BIG), BIG, colour] });
  t.push({ text: [x, 86, fit(c.status, MAX_MID), MID, colour] });
  if (c.det) t.push({ text: [x, 108, fit(c.det, MAX_MID), MID, colour] });
});

// The LED must never contradict the screen. On Display 11 the lamp and the board
// were computed by two separate scripts, and when the panel showed a stale
// render the two disagreed. Here the screen publishes what it drew and the LED
// condition only reads that, so they cannot drift apart.
const faults = cols.filter((c) => c.red).map((c) => c.name);
await global.set('robot_fault', faults.join(','));

console.log('robotskärm: ' + cols.map((c) => c.name + '=' + c.hero + '/' + c.status + (c.red ? ' ROD' : '')).join('  '));
return JSON.stringify(t);
