## 2026-11-14 — shortInterestCoaching fresh-DTC test crossed 60d ancient ceiling — FIXED

> **kind:** `FINDING`

| Field | Detail |
| --- | --- |
| **Symptom** | `verify` on `main` @ `315d5100` failed: `shortInterestCoaching: renders for a fresh DTC read` — `line` was null (ancient guard). |
| **Root cause** | Fixed `as_of: 2026-09-15` aged past `FUNDAMENTALS_ANCIENT_CEILING_MS` vs real `Date.now()` in CI (2026-11-14). |
| **Fix** | Pin rolling `readMs` / `as_of` like the sibling ctx.readMs regression test. |
| **Status** | Fixed. |