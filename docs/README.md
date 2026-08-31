# docs

Notes and artefacts that belong to this Homey installation rather than to the
app itself. `.homeyignore` keeps this folder out of the app package.

## status-for-vibble.homeyscript.js

The HomeyScript that builds the JSON templates for the "Status för Vibble"
screens. The board is split across four panels, and one script serves all of them
so the thresholds and the appliance rules cannot drift apart between copies; the
first argument field picks the screen. It lives inside four flow cards in the
Advanced Flow of the same name, one per screen; this copy exists so the logic is
versioned somewhere other than the Homey database.

| Screen | Panel | MAC | Canvas | Contents | Written |
|---|---|---|---|---|---|
| 9  | Display 9  | `0000057CCBB6B294` | 384x168 | namnsdag, post, sopor | 04:00 daily |
| 10 | Display 10 | `000004F16309B296` | 384x168 | temperatures, heat pumps, outdoor 24 h | every 15 min |
| 11 | Display 11 | `8506bfa0` device, `000004F01C38B29D` | 384x168 | appliances, cold storage | on change |
| 14 | Display 14 | `F5CACAC83E325D41` | 400x300 | everything, as a summary | hourly and on change |

The three small panels are M3 2.9" with `rotatebuffer=3`: the framebuffer is
stored portrait and the AP turns it, so the templates are written in landscape.

Display 11 also drives its own LED. The Flow hangs an alarm check off the
Display 11 template card and sends the app's new "Flash the LED" action either
with a duration, when something is out of bounds, or with zero minutes to switch
it off, so the lamp and the text on the panel can never disagree.

Do not expect the lamp to be prompt. Commands to a tag travel the same queue as
image data and are only handed over when the tag next checks in, which the AP's
`maxsleep` caps at sixty minutes. Measured here: 45 s to light and 30 s to
extinguish while the AP's web interface was open (which suspends tag sleep), but
an hour is the worst case with nobody watching.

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
