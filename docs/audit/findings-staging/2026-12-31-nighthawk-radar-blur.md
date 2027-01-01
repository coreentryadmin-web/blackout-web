## 2026-12-31 — [P3] Night Hawk radar looked soft: drawn at 865px, shown at 865.6px — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED |
| **Where** | `src/features/nighthawk/components/command/MagRadar.tsx` |

**Root cause.** The canvas took its CSS size from the panel, which is a fraction of a pixel wide and
starts on a half pixel (live: 865.625px wide at x 262.5, 1 device pixel per CSS pixel). Its bitmap is a
whole number, 865, so the browser stretched it and smeared every line and label.

**Fix.** The canvas is sized and placed on whole device pixels, and labels are drawn on whole pixels.
