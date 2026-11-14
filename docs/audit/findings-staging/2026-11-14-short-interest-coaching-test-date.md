# verify RED — shortInterestCoaching test date bomb — FIXED

> **kind:** FINDING

## Symptom

`verify` on `main@315d5100` failed: `shortInterestCoaching: renders for a fresh DTC read` — `line` was null (hardcoded `as_of: 2026-09-15` crossed 60-day `fundamentalsAncient` ceiling on CI clock).

## Fix

Roll `as_of` to 5 days before `Date.now()` in that test (same pattern as sibling freshness tests).

| **Status** | FIXED (PR pending) |