# Command Center drawn far larger than the rest of the site — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3, visual |

**What was wrong.** On a 3432 px wide screen the page set its text at 14 to 18 px, controls at 46 px and the headline at 76 px, while HELIX is mostly 9 to 13 px. One column of trades was also stretched over about 2,500 px. #8146 only took back an enlargement and the headline, so it still read as zoomed in.

**Fix.** Type and control sizes are now tokens: phones keep the larger ones, desktops get 12 to 15 px. Pictures, rows, bars and the chat columns shrink with them. From 1,500 px of board width, finished trades sit beside the day or the trade in focus. The day line in the bar is left out when the day board, which shows the same thing, is up.

**Also fixed.** The hour labels over the day chart had the rows' minimum width plus their own margin, so on a laptop they ran wider than the bars and "4:00" was cut off.
