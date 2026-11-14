# shortInterestCoaching test date-bomb — verify RED on main

> **kind:** FINDING

## Symptom

CI `verify` on `main@315d51004`: `shortInterestCoaching: renders for a fresh DTC read` failed — `line` was `null` (assert.match on null).

## Root cause

Fixture `as_of: "2026-09-15"` crossed `FUNDAMENTALS_ANCIENT_CEILING_MS` (60d) on 2026-11-14; production guard correctly withheld the coaching line.

## Fix

Use rolling `as_of` (5d ago) in the fresh-DTC test, same discipline as the adjacent `ctx.readMs` test.

| **Status** | FIXED |