# verify RED — shortInterestCoaching test date bomb — FIXED

> **kind:** `FINDING`

## Symptom

CI `verify` on `main@315d51004`: `shortInterestCoaching: renders for a fresh DTC read` failed — `assert.match(line!, ...)` received `null`.

## Root cause

Test used fixed `as_of: "2026-09-15"` with no `ctx.readMs`; production code uses `ctx.readMs ?? Date.now()`. By Nov 2026 the read crossed `fundamentalsAncient` and coaching correctly omitted.

## Fix

Rolling `readMs` + 2-day-old `as_of` in the test (same pattern as the sibling `ctx.readMs` test).

## Status

| **Status** | FIXED |