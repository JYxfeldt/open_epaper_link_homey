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

Display 10 is laid out in two columns, outdoors on the left and the heat pumps on
the right, set in bahnschrift20 rather than the small built-in font. Both pumps
report the room they sit in through `measure_temperature`, so each shows what it
is like now next to its target and mode.

Display 11 is set in bahnschrift20 too, but full width rather than in columns:
its values run as long as "Vald, ej startad", and two columns would force
abbreviating them. It gains the height instead by tightening the row pitch to 22
pixels, which leaves four fixed rows and two for the alarm.

How the alarm rows degrade matters, because the alarm is the point of that
screen:

- one or two appliances out of bounds: a line each, name and temperature
- three or more: the temperatures are dropped and the names are packed across
  the same two lines, since which appliance is wrong matters more than by how
  much, and the summary row already gives the count
- more names than fit: the last line ends in "+N till"

All seven cold appliances fit in the packed form, so the last case is only a
safety net.

Display 9 carries the sunrise and sunset times. They come from Homey's own cron
manager as `[[homey:manager:cron|sunrise]]` and `|sunset`, already formatted as
local `HH:MM`, so unlike times the script works out itself they need no timezone
handling. Note that those token strings contain a pipe, which is also the
argument separator: that is safe only because Homey substitutes the tokens before
the script sees the argument, and neither value ever contains a pipe.

Display 11 also drives its own LED. The Flow hangs an alarm check off the
Display 11 template card and sends the app's new "Flash the LED" action either
with a duration, when something is out of bounds, or with zero minutes to switch
it off, so the lamp and the text on the panel can never disagree.

Do not expect the lamp to be prompt. Commands to a tag travel the same queue as
image data and are only handed over when the tag next checks in, which the AP's
`maxsleep` caps at sixty minutes. Measured here: 45 s to light and 30 s to
extinguish while the AP's web interface was open (which suspends tag sleep), but
an hour is the worst case with nobody watching.

## Acknowledging an alarm with the button

Display 11's tag type lists both `led` and `button`. Pressing the button wakes
the tag, so it checks in immediately and reports the press; that is the one path
that is not delayed by the sleep schedule.

The Flow treats a press as "I have seen this", not as "switch the lamp off". It
stores the alarm's signature - the sorted names of whatever is out of bounds - in
`vibble_ack_sig`, and the condition that decides whether to flash compares the
current signature against it:

- signature empty: nothing is wrong, the acknowledgement is cleared so a later
  alarm counts as new, and the lamp is switched off
- signature equals the stored one: already acknowledged, do not flash
- anything else: a new alarm, or a different set of appliances, so flash

The flash pattern is short, twenty minutes, and is re-armed on every write to
Display 11. Acknowledging therefore stops the re-arming and the lamp dies out on
its own rather than depending on a prompt downlink.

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
