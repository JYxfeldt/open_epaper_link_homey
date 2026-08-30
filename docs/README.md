# docs

Notes and artefacts that belong to this Homey installation rather than to the
app itself. `.homeyignore` keeps this folder out of the app package.

## status-for-vibble.homeyscript.js

The HomeyScript that builds the JSON template for the "Status för Vibble" board
on the 400x300 BWR panel (`F5CACAC83E325D41`, Homey device `809ba0dd`). It lives
inside a flow card in the Advanced Flow of the same name; this copy exists so the
logic is versioned somewhere other than the Homey database.

What it does:

- reads the temperatures, heat pumps and Home Connect appliances straight from
  the device capabilities
- tells a running appliance from a merely selected one by whether
  `bshc_string.remaining_time` is still being written, not by
  `bshc_string.progress`; measured on a dryer mid-programme, progress froze at
  "0%" when the programme started while remaining_time counted down once a
  minute, and a dishwasher that was only selected still held a 21-hour-old
  remaining_time
- derives the 24 h outdoor max/min as the median across three independent
  outdoor sources, so one flaky sensor cannot skew it
- flags cold storage outside its limits (fridge at or above 7 °C, freezer warmer
  than −16 °C) and lists the offenders in red in the right-hand column
- formats every clock time in Homey's own timezone, because HomeyScript itself
  runs in UTC

The Flow updates the panel every 15 minutes, on a genuine cold-storage threshold
crossing in either direction, and when an appliance programme starts. Two
HomeyScript condition cards keep the e-paper from being rewritten too often: one
compares the current set of out-of-bounds appliances with the previous set and
passes only on a real change, the other enforces a minimum gap between
appliance-driven updates.
