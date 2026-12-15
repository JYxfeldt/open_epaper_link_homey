#!/usr/bin/env node
//
// Simulates car() from docs/robot-template.homeyscript.js across every mode and
// measures each produced string against the panel's real font metrics.
//
//   node sim-car-row.js
//
// The function body is lifted out of the template file itself rather than
// retyped, so the simulation cannot drift from what is deployed.

const fs = require('fs');
const path = require('path');
const SRC = process.env.TPL || path.join(__dirname, 'robot-template.homeyscript.js');
const src = fs.readFileSync(SRC, 'utf8');

const slice = (from, to) => {
  const a = src.indexOf(from), b = src.indexOf(to);
  if (a < 0 || b < 0) throw new Error(`could not find ${a < 0 ? from : to}`);
  return src.slice(a, b);
};
const body = slice('const PLUG_STATE', '// ---- draw');

const NAME_W = 104;   // NAME_X 6 .. VALUE_X 110
const VALUE_W = 269;  // VALUE_X 110 .. 379
const SPACE_ADVANCE = 7;
function loadVlw(file) {
  const b = fs.readFileSync(file);
  const n = b.readInt32BE(0);
  const f = { g: {}, ascent: b.readInt32BE(16) };
  for (let i = 0; i < n; i++) {
    const o = 24 + i * 28;
    f.g[b.readInt32BE(o)] = { advance: b.readInt32BE(o + 12) };
  }
  return f;
}
// Fetched from the AP on first use by measure-text.js and cached next to it.
const vlwPath = (n) => {
  const here = path.join(__dirname, `${n}.vlw`);
  if (!fs.existsSync(here)) {
    throw new Error(`${n}.vlw saknas. Hämta fonterna först:\n  node measure-text.js ${n} "test"`);
  }
  return here;
};
const FONTS = { BIG: loadVlw(vlwPath('bahnschrift30')), MID: loadVlw(vlwPath('bahnschrift20')) };
const width = (f, s) => [...s].reduce((a, ch) => a + (ch === ' ' ? SPACE_ADVANCE : (FONTS[f].g[ch.codePointAt(0)] || { advance: SPACE_ADVANCE }).advance), 0);
// t0_14b_tf is a built-in GFX font with no .vlw to read. Calibrated against the
// real panel: "senast 24 kWh" 13 chars -> 97 px, "ingen start planerad" 20 -> 137.
const SMALL_PX_PER_CHAR = 7.5;

const CHARGER = 'charger', CAR = 'car';
const MAX_BIG = 18, MAX_MID = 28;
const fit = (s, n) => { const t = String(s == null ? '' : s); return t.length <= n ? t : t.slice(0, n); };
const hhmm = (d) => d.toLocaleTimeString('sv-SE', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit', hour12: false });

let STATE = {};
const fresh = new Date().toISOString();
const capObj = (id, c) => (STATE[id] && c in STATE[id] ? { value: STATE[id][c], lastUpdated: STATE[`${id}:stamp`] || fresh } : null);
const cap = (id, c) => { const o = capObj(id, c); return o && o.value !== undefined ? o.value : null; };

const carFn = new Function('PLUGSRC', 'CHARGER', 'CAR', 'cap', 'capObj', 'fit', 'hhmm', 'MAX_BIG', 'MAX_MID',
  `${body}\nreturn car;`)(null, CHARGER, CAR, cap, capObj, fit, hhmm, MAX_BIG, MAX_MID);

const base = {
  charger: { charger_status: 'Standby', measure_voltage: 230, 'meter_power.lastCharge': 0, target_charger_current: 12, evcharger_charging: false, evcharger_charging_state: 'plugged_out' },
  car: { byd_last_update: '28. 11. 10:32', measure_battery: 78, ev_charging_state: 'plugged_out', byd_range: 310, byd_time_to_full: 0, byd_at_home: false },
};
const clone = () => JSON.parse(JSON.stringify(base));

const cases = {
  'bil borta': (s) => s,
  'bil hemma, ej inkopplad': (s) => { s.car.byd_at_home = true; return s; },
  'inkopplad, väntar': (s) => { s.car.byd_at_home = true; s.car.ev_charging_state = 'plugged_in'; s.charger.charger_status = 'Paused'; s.charger.evcharger_charging_state = 'plugged_in_paused'; return s; },
  'laddar': (s) => { s.car.byd_at_home = true; s.car.ev_charging_state = 'plugged_in_charging'; s.car.byd_time_to_full = 95; s.charger.charger_status = 'Charging'; s.charger.evcharger_charging = true; s.charger['meter_power.lastCharge'] = 12.43; return s; },
  'laddar, ingen tid kvar-uppgift': (s) => { s.car.byd_at_home = true; s.car.ev_charging_state = 'plugged_in_charging'; s.charger.evcharger_charging = true; s.charger['meter_power.lastCharge'] = 7.2; return s; },
  'laddat klart (dagens verkliga läge)': (s) => { s.car.byd_at_home = true; s.car.measure_battery = 100; s.car.byd_range = 420; s.car.ev_charging_state = 'plugged_in'; s.charger.charger_status = 'Completed'; s.charger['meter_power.lastCharge'] = 23.985; return s; },
  'laddat klart, >99 kWh': (s) => { s.car.byd_at_home = true; s.car.measure_battery = 100; s.car.ev_charging_state = 'plugged_in'; s.charger.charger_status = 'Completed'; s.charger['meter_power.lastCharge'] = 104.6; return s; },
  'laddaren offline': (s) => { s.charger.charger_status = 'offline'; return s; },
  'laddaren FEL': (s) => { s.charger.charger_status = 'error'; return s; },
  'laddardata gammal, bilen frisk': (s) => { s['charger:stamp'] = new Date(Date.now() - 2.5e7).toISOString(); s.car.byd_at_home = true; return s; },
  'bildata gammal, laddaren frisk': (s) => { s['car:stamp'] = new Date(Date.now() - 2.5e7).toISOString(); s.charger.evcharger_charging_state = 'plugged_in'; return s; },
  'båda gamla': (s) => { s['charger:stamp'] = new Date(Date.now() - 2.5e7).toISOString(); s['car:stamp'] = new Date(Date.now() - 2.5e7).toISOString(); return s; },
  'bilen saknar batteriprocent': (s) => { delete s.car.measure_battery; s.car.byd_at_home = true; return s; },
};

let worstBig = 0, worstSmall = 0, bad = 0;
for (const [label, mutate] of Object.entries(cases)) {
  STATE = mutate(clone());
  const r = carFn();
  const nameW = width('MID', fit(r.name, 10));
  const bigW = width('BIG', fit(r.status, MAX_BIG));
  const smallW = Math.ceil(fit(r.det, MAX_MID).length * SMALL_PX_PER_CHAR);
  worstBig = Math.max(worstBig, bigW); worstSmall = Math.max(worstSmall, smallW);
  const over = [nameW > NAME_W && `NAMN ${nameW}>${NAME_W}`, bigW > VALUE_W && `STATUS ${bigW}>${VALUE_W}`, smallW > VALUE_W && `DETALJ ~${smallW}>${VALUE_W}`].filter(Boolean);
  if (over.length) bad++;
  console.log(`${label.padEnd(36)} ${r.name} | ${String(r.status).padEnd(13)} | ${String(r.det).padEnd(22)} ${r.red ? 'ROD' : '   '} namn ${String(nameW).padStart(3)} status ${String(bigW).padStart(3)} detalj ~${String(smallW).padStart(3)} ${over.length ? '<<< ' + over.join(', ') : ''}`);
}
console.log(`\nbredaste status ${worstBig}/${VALUE_W} px, bredaste detalj ~${worstSmall}/${VALUE_W} px, ${bad} fall över bredden`);
