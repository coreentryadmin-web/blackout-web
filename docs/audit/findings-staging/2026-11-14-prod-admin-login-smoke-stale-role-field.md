> **kind:** FINDING

## prod-admin-login-smoke.mjs checked `/api/admin/me`'s response for a `role` field that route has never returned — FIXED

| | |
|---|---|
| **Area** | `scripts/prod-admin-login-smoke.mjs` (admin-route API-contract drift, round 597 "oracle-parity" sweep) |
| **Severity** | P3 — tooling integrity, not a live product bug |
| **Status** | FIXED |

### What's actually wrong

`prod-admin-login-smoke.mjs` mints a real prod Clerk admin session, drives a real browser login,
then sanity-checks the admin session by calling `GET /api/admin/me` and computing the whole smoke
test's final `report.ok` as:

```js
report.ok =
  report.steps.every((s) => s.ok !== false) &&
  report.adminMe.status === 200 &&
  report.adminMe.body?.role === "admin" &&
  !hasErrorBoundary;
```

The route's real handler (`src/app/api/admin/me/route.ts`) calls `getAdminStatus()`
(`src/lib/admin-access.ts`), whose return type is `{ admin: boolean; email: string | null }` — it
has **never** returned a `role` field. There is no `body.role` anywhere in the response; the
script's own `role === "admin"` check is comparing `undefined === "admin"`, which is always
`false`.

Net effect: this smoke test reports **FAIL (`report.ok === false`, `process.exit(1)`) on every
single real, fully-successful admin login** — the exact silent-contract-drift failure mode this
round was dispatched to look for: the route is reachable, the session is genuinely admin, nothing
in the product is broken, and the audit script itself reports a false negative every time it runs.

### Live evidence (confirmed against production, not just read from source)

Minted a real temporary Clerk admin session via the same `mintClerkPremiumSession` helper this
script's own sibling scripts use, and called the real route directly:

```
GET https://blackouttrades.com/api/admin/me  (real admin __session cookie)
status: 200
body: {"admin":true,"email":"claude-audit-temp+hy89m@blackouttrades.com"}
```

`body.role` is `undefined` — confirming the script's check could never pass. Temp user deleted
immediately after (confirmed via the helper's own cleanup, which the standing "Access reality"
policy requires).

### Why this matters

This is the same class of bug the round-595 pivot hypothesized: a validator script authenticating
as admin and reading an `/api/admin/...` route whose real response shape silently diverged from
what the script assumes — here, almost certainly because `getAdminStatus()`'s shape (`admin`
boolean) was never what this particular ad-hoc smoke script was written against, or an earlier
route shape was renamed/simplified and this script (not wired into `package.json`, so never run by
CI or any routine sweep) was never updated. Anyone running this script manually to sanity-check a
prod admin login after a deploy gets a false "login is broken" signal and has to re-derive, by
hand, that the failure is in the checker, not the product — exactly the cost this toolkit exists to
avoid.

### The fix

Changed the check to read the field the route actually returns, with an inline comment recording
the live-verified real shape so this doesn't silently drift back:

```js
report.ok =
  report.steps.every((s) => s.ok !== false) &&
  report.adminMe.status === 200 &&
  // GET /api/admin/me (admin-access.ts's getAdminStatus) returns { admin: boolean, email },
  // never a `role` string — confirmed live 2026-11-14 (admin.body === {"admin":true,"email":
  // "..."}) . The old `.role === "admin"` check read `undefined === "admin"` on every real
  // run, so this smoke test reported FAIL on a fully successful admin login, every time.
  report.adminMe.body?.admin === true &&
  !hasErrorBoundary;
```

No product code touched — this is purely the audit script's own stale assumption about a route it
does not own. `node --check scripts/prod-admin-login-smoke.mjs` confirms the file still parses;
the script is not wired to `npm test`/`tsc` (plain `.mjs`, driven manually against prod per its own
header), so there is no automated regression test to add here beyond the live-verified comment —
consistent with how this toolkit treats other ad-hoc, not-npm-wired prod smoke scripts.

### Blast radius

Single call site (`report.adminMe.body?.role`), single file. No other script in this sweep reads
`/api/admin/me`'s body for a `role` field — `scripts/validate-prod-admin-ui.mjs` and
`scripts/audit/lib/admin-e2e-auth.mjs`'s own probes already correctly read `.admin` (e.g.
`scripts/validate-prod-admin-ui.mjs`: `me.ok && meJson.admin ? "PASS" : "WARN"`), confirming `admin`
boolean is and has been the one real, stable field name platform-wide — this script alone had
drifted.
