## 2026-12-31 — [P1] Night Hawk page could not scroll on a computer — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED |
| **Where** | `NighthawkPageShell.tsx`, `src/app/nighthawk-v2.css` |

**Root cause.** `nighthawk-page-shell-fill` locks the page to one screen with `overflow: hidden`. It was
written for the old command deck, whose panes scrolled by themselves. The Command page that replaced the
deck has no such panes, so everything below the first screen was cut off. Phones were fine: the rule
starts at 821px. Live on a 3432x1308 window: 1,713px of page inside a 1,220px box.

**Why it was missed.** The page was checked by full-page screenshots of a preview without the shell.

**Fix.** The page no longer asks for the lock, and the rule on its inner box now needs the lock class too.
