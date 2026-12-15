// Påminnelsen för en vitvara som står färdig utan att ha plockats ur.
//
// Lever i åtgärdskortet i den avancerade flödet "Vitvara ohanterad". Den här
// kopian finns så att koden är versionerad någon annanstans än i Homeys databas.
//
// Kedjan: cron var 15:e minut -> det här kortet (returnerar texten, eller "")
// -> villkorskort som läser `vitvara_pam_skicka` -> flödet "Skicka meddelande".
// Villkoret går via global store därför att ett villkorskort inte kan läsa ett
// annat korts returvärde; samma lösning som kyl/frys-larmet använder.
//
// VIKTIGT: regeln för vad "slutförd men ohanterad" betyder står INTE här. Den
// står i blocket mellan ==== BEGIN vitvara-klar ==== och ==== END ====, som är
// byte-identiskt med samma block i status-for-vibble.homeyscript.js. Panelen
// och påminnelsen kör därmed exakt samma kod och kan inte säga olika saker.
// Se docs/vitvara-klar.snippet.js. Ändra aldrig bara den ena.

const BLACK = 1, RED = 2; // oanvända här, finns för att blocket ska kunna klistras rakt av

// HomeyScript kör i UTC, så varje klockslag måste formateras i Homeys egen
// tidszon eller det läser två timmar fel på sommaren.
let TZ = 'Europe/Stockholm';
try {
  const info = await Homey.system.getInfo();
  if (info && info.timezone) TZ = info.timezone;
} catch (err) { /* behåll standardvärdet */ }
const hhmm = d => d.toLocaleTimeString('sv-SE', {
  timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false,
});

const devices = await Homey.devices.getDevices();
function capObj(id, c) {
  const d = devices[id];
  if (!d || !d.capabilitiesObj || !d.capabilitiesObj[c]) return null;
  return d.capabilitiesObj[c];
}

const WASH = '1fd74279-7b1d-49fd-8844-5e4b7d6ba680';
const DRY  = 'd715027b-f2f4-4fdb-8067-2a70e17b28c8';
const DISH = 'ba61b0a6-8bb6-44f3-8d5a-530e1346660c';
const APPLIANCES = [[WASH, 'Tvätt'], [DRY, 'Tork'], [DISH, 'Disk']];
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

// ---- påminnelsen -------------------------------------------------------
// Två påminnelser per körning, och sedan tyst. Var 60:e minut hela natten vore
// värre än ingen påminnelse alls.
//
// Ugnen har INGA gränser och får därför aldrig någon påminnelse härifrån.
// Den kan inte ha tillståndet "klar men ohanterad": END_OF_CYCLE inträffar
// inte (mätt genom en hel gräddning 2026-11-28, se docs/ugnslogg-2026-11-28.md),
// luckan ljuger - measure_doorState stod på "Open" i nästan tre timmar medan
// ugnen höll 230 grader - och efter en gräddning är ugnen omojlig att skilja
// från en ugn i vila med ett program valt.
//
// Själva färdighändelsen är däremot observerbar som en övergång, och hanteras
// av flödet "Vitvara klar", som gör en engångsavisering i stället för att tjata.
//
// Tystnaden ligger som DATA, inte som en gren: ugnen går fortfarande genom
// exakt samma delade regel som de tre andra, den har bara inga tidpunkter att
// lösa ut på.
const DUE_MIN = { Ugn: [], '*': [60, 180] };
const granser = namn => DUE_MIN[namn] || DUE_MIN['*'];

// Tyst efter midnatt. En påminnelse som faller inom tystnaden räknas INTE som
// skickad, så den går ut när fönstret öppnar igen i stället för att tappas.
//
// Tystnaden gäller ugnen också, och det är ett medvetet val snarare än en
// förbiseende: END_OF_CYCLE betyder att programmet är SLUT, alltså att värmen
// redan är av - ugnen svalnar passivt, vilket kylkurvan visar. Det finns alltså
// inget farligt att väcka någon för. Vore signalen i stället "ugnen står på och
// ingen är hemma" vore svaret ett annat, men det är ett annat larm än det här.
const QUIET_FROM = 0;   // 00:00
const QUIET_TO   = 7;   // 07:00
const PAM_KEY = 'vitvaror_paminnelser';

const hour = Number(new Date().toLocaleString('sv-SE', { timeZone: TZ, hour: '2-digit', hour12: false }));
const quiet = hour >= QUIET_FROM && hour < QUIET_TO;

// Namnen som används i texten. Panelen skriver "Tork" därför att kolumnen är
// 144 px bred; ett push-meddelande har ingen sådan gräns och följer i stället
// ordvalet i flödet "Vitvara klar" ("Nu är torktumlaren klar!").
const LONG = { 'Tvätt': 'Tvättmaskinen', 'Tork': 'Torktumlaren', 'Disk': 'Diskmaskinen', 'Ugn': 'Ugnen' };
// Tvätt blir sur, mat blir kall. Verbet får följa saken.
const VERB = {
  'Ugn': { ett: ' och står orörd', tva: ' och står fortfarande orörd' },
  '*':   { ett: ' och är inte urplockad', tva: ' och står fortfarande inte urplockad' },
};

let sentState = {};
try {
  const v = await global.get(PAM_KEY);
  if (v && typeof v === 'object') sentState = v;
} catch (err) { /* börja om från tomt */ }

const states = await applianceStates();
const next = {};
const due = [];

// ALL_APPLIANCES, inte APPLIANCES: ugnen är med här men inte på panelen.
for (const [id, name] of ALL_APPLIANCES) {
  const st = states[id];
  if (!st || st.kind !== 'klar') continue;
  // Nyckeln bär klartidpunkten, så en ny körning får ett rent blad av sig själv
  // och gamla nycklar faller bort utan särskild städning.
  const key = id + '|' + st.at;
  const already = Number(sentState[key] || 0);
  const mins = Math.floor((Date.now() - st.at) / 60000);
  const reached = granser(name).filter(d => mins >= d).length;
  next[key] = already;
  if (reached > already && !quiet) {
    next[key] = reached;
    due.push({ kort: name, name: LONG[name] || name, at: st.at, mins, steg: reached, grader: st.grader });
  }
}

try { await global.set(PAM_KEY, next); } catch (err) { /* inte fatalt */ }

// Provkörningskortet läser gränserna härifrån i stället för att bära egna
// siffror, så det kan inte säga en sak medan påminnelsen gör en annan.
try { await global.set('vitvaror_pam_granser', DUE_MIN); } catch (err) { /* inte fatalt */ }

const grad = d => (d.grader ? ' (' + d.grader + '°)' : '');

let msg = '';
if (due.length === 1) {
  const d = due[0];
  const v = VERB[d.kort] || VERB['*'];
  msg = d.name + ' blev klar ' + hhmm(new Date(d.at)) + (d.steg >= 2 ? v.tva : v.ett) + grad(d) + '.';
} else if (due.length > 1) {
  msg = due.map(d => d.name.toLowerCase() + ' (klar ' + hhmm(new Date(d.at)) + grad(d) + ')').join(' och ');
  msg = msg.charAt(0).toUpperCase() + msg.slice(1) + ' står och väntar på att tas om hand.';
}

// Villkorskortet läser den här, inte returvärdet.
try { await global.set('vitvara_pam_skicka', msg !== ''); } catch (err) { /* inte fatalt */ }

return msg;
