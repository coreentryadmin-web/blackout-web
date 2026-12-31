# Command Center: standby pushed out a healthy worker, and Trade Monkey's part sales were not read — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P2 |

**Standby.** A Redis read that times out returns null, the same as "no lease". A frozen market-worker counted three of those and overwrote the live worker's lease, 14 times in 30 minutes. It now claims with `SET NX`, so only Redis can say the lease is free.

**Its Discord connection.** Next bundled the missing optional `bufferutil` into an empty object, so `ws` threw `b.mask is not a function` on every frame of 48 bytes or more. It is now a real require that fails, and `ws` uses its own code. Checked on the built chunk.

**Part sales.** After a part sale Trade Monkey's tool rewrites the post to `OPEN · …` with `TRIM1`, `TRIM2` lines. That word wasn't known, so the whole trade (SPX 7230P, two parts sold at +135.3% and +143.1%) vanished from the page. The entry and every part sold are now read, and a later `CLOSED` weighs all of them.
