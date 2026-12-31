import { randomUUID } from "node:crypto";
import { sharedCacheGet, sharedCacheSet, sharedCacheSetNx } from "@/lib/shared-cache";

/**
 * One process at a time does the Discord work. The dedicated worker always wins. The standby steps in
 * only after the lease has been gone for a while, so a normal deploy doesn't pass it back and forth.
 */
const KEY = "command-center:leader";
const TTL_SEC = 20;
const PATIENCE = 3;
const me = randomUUID();
type Lease = { id: string; primary: boolean };

export function decide(cur: Lease | null, self: Lease, missed: number): { take: boolean; missed: number } {
  if (cur?.id === self.id) return { take: true, missed: 0 };
  if (self.primary) return { take: !cur?.primary, missed: 0 };
  if (cur) return { take: false, missed: 0 };
  return { take: missed + 1 >= PATIENCE, missed: missed + 1 };
}

let missed = 0;
export async function holdLease(primary: boolean): Promise<boolean> {
  const self = { id: me, primary };
  const d = decide(await sharedCacheGet<Lease>(KEY), self, missed);
  missed = d.missed;
  // "Nothing there" can also mean this process was too busy to hear Redis answer. So a standby steps in
  // only if Redis itself finds the lease free; it must never push out a worker that is doing its job.
  if (d.take && !primary && missed > 0) {
    missed = 0;
    return sharedCacheSetNx(KEY, self, TTL_SEC);
  }
  if (d.take) await sharedCacheSet(KEY, self, TTL_SEC);
  return d.take;
}
