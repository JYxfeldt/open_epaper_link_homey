//
// Delad kod: "vitvara slutförd men inte urplockad".
//
// Detta är blocket mellan `==== BEGIN vitvara-klar ====` och `==== END ====`
// i docs/status-for-vibble.homeyscript.js. Samma princip som
// docs/cold-limits.snippet.js: blocket ska vara BYTE-IDENTISKT överallt där det
// förekommer. Inget utanför blocket får bära en egen regel för vad "klar"
// betyder - det var precis så kyl/frys-trösklarna drev isär och lät panelen
// visa 7/-16 medan larmet körde 10/-12.
//
// Idag finns blocket på ett (1) ställe: de fyra HomeyScript-korten i den
// avancerade flödet "Status för Vibble", som alla fyra bär identisk kod.
// Lägger man till ett påminnelseflöde ska det köra samma block, inte en egen
// tolkning av samma data.
//
// ---------------------------------------------------------------------------
// VAD ENHETERNA FAKTISKT EXPONERAR (läst 2026-11-21, inte antaget)
// ---------------------------------------------------------------------------
// Tvättmaskin  1fd74279-7b1d-49fd-8844-5e4b7d6ba680  com.home-connect:washer
// Torktumlare  d715027b-f2f4-4fdb-8067-2a70e17b28c8  com.home-connect:dryer
// Diskmaskin   ba61b0a6-8bb6-44f3-8d5a-530e1346660c  com.home-connect:dishwasher
//
// Capabilities: alarm_contact, bshc_string.remaining_time,
// bshc_string.progress, remote_control_start_allowed, remote_control_active
// (diskmaskinen har dessutom onoff).
//
//  - Inget programstatus-fält finns. progress fryser på "0%" hela körningen.
//  - Ingen effekt heller: energy_power-loggen är tom för alla tre och
//    energy_value_constant är 0. Allt som bygger på watt är uteslutet.
//    (Det finns separata mätuttag - se "Starta om Bosch-Siemens app" - men de
//    hör inte till dessa enheter och används inte här.)
//  - Kvar: luckan, via alarm_contact. true = öppen.
//
// Home Connect nollar remaining_time till **null** när programmet tar slut.
// Den skriver aldrig "0:00". Den gamla koden testade null först och `mins <= 0`
// efteråt, så 'Färdig'-grenen var död kod och allt färdigt föll igenom till
// "Ingen körning".
//
// ---------------------------------------------------------------------------
// VAR TIDPUNKTEN BOR
// ---------------------------------------------------------------------------
// remaining_time.lastUpdated ÄR sekunden programmet tog slut, men den är inte
// att lita på över tid: flödet "Starta om Bosch-Siemens app" startar om
// com.home-connect varje natt 03:22 och dessutom vid effektavvikelse, och en
// omstart kan flytta eller nollställa lastUpdated.
//
// Därför kopieras tidpunkten första gången den ses till global store under
// nyckeln `vitvaror_klara`, och läses därefter därifrån:
//
//   vitvaror_klara = { "<enhets-id>": { at: <ms>, name: "Tork" }, ... }
//
// Samma store som `vibble_drawn_sig` och `vibble_last_write` ligger i.
// Posten tas bort så fort luckan öppnats efter `at`.
//
// Två platta taggar publiceras bredvid, för flöden som inte vill läsa JSON:
//
//   vitvaror_oklara          "Tork"  eller "Disk,Tork"  eller ""
//   vitvaror_oklara_minuter  heltal, åldern på den äldsta oavhämtade
//
// En påminnelse SKA läsa dessa och inte härleda om regeln själv.
//
// ---------------------------------------------------------------------------
// BLOCKET (kopia - källan är status-for-vibble.homeyscript.js)
// ---------------------------------------------------------------------------
// Förutsätter att dessa finns i den omgivande koden:
//   capObj(id, capability)   -> capabilitiesObj-posten eller null
//   hhmm(date)               -> "HH:MM" i Homeys tidszon, inte UTC
//   APPLIANCES               -> [[id, namn], ...]
//   FRESH_MS                 -> 20 * 60 * 1000
//
// Se status-for-vibble.homeyscript.js för den gällande texten. Ändra ALDRIG
// bara den ena.

// ---------------------------------------------------------------------------
// TILLAGT 2026-11-28: UGNEN
// ---------------------------------------------------------------------------
// Ugn  3ee3e950-f613-4e83-ae02-40c0c67d8e0f  com.electrolux-aeg.ocp:oven
//
// Ugnen bor i SAMMA block men läses med en egen regel, eftersom den rapporterar
// helt andra saker än Home Connect-maskinerna. Se kommentarerna i blocket för
// mätningarna. Kort:
//
//   - measure_applianceState är humaniserad ("Ready To Start"); råenumet står i
//     villkorskortet applianceState_is. enumv() normaliserar tillbaka.
//   - END_OF_CYCLE ÄR tillståndet "klar och ohanterad". Inget luckkriterium.
//   - measure_doorState går inte att använda: den pollas, och en ugnslucka
//     öppnas och stängs mellan två pollningar.
//   - onoff betyder inte "ugnen är på".
//   - temperaturen används inte för detektion, bara i texten.
//
// APPLIANCES = panelens tre rader. ALL_APPLIANCES = de tre plus ugnen, och det
// är den listan tillståndet och påminnelsen går igenom. Panelen har ingen plats
// för en fjärde rad.
//
// Påminnelsegränserna bor INTE här utan i påminnelseskriptet, eftersom de hör
// till utskicket och inte till regeln: Ugn 15/45 min, övriga 60/180 min.
