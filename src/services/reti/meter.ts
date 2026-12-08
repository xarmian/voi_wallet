/**
 * Counts Réti node reads by kind and times the list and the names, so the
 * read budget can be checked in a dev build. It logs counts and durations
 * only, never an address.
 */
export type ReadKind =
  | 'algod.boxes'
  | 'algod.box'
  | 'algod.account'
  | 'algod.app'
  | 'algod.params'
  | 'algod.simulate'
  | 'indexer.transactions';

export interface ReadMeter {
  count(kind: ReadKind): void;
  mark(event: 'list' | 'names'): void;
  snapshot(): {
    counts: Partial<Record<ReadKind, number>>;
    msToList?: number;
    msToNames?: number;
  };
  report(label: string): void;
}

const isDev = (): boolean => typeof __DEV__ !== 'undefined' && __DEV__;

export function createReadMeter(now: () => number = Date.now): ReadMeter {
  const started = now();
  const counts: Partial<Record<ReadKind, number>> = {};
  let msToList: number | undefined;
  let msToNames: number | undefined;
  return {
    count(kind) {
      counts[kind] = (counts[kind] ?? 0) + 1;
    },
    mark(event) {
      if (event === 'list' && msToList === undefined)
        msToList = now() - started;
      if (event === 'names' && msToNames === undefined)
        msToNames = now() - started;
    },
    snapshot() {
      return { counts: { ...counts }, msToList, msToNames };
    },
    report(label) {
      if (!isDev()) return;
      console.log(`[reti] ${label}`, this.snapshot());
    },
  };
}

/** A meter that counts nothing, for callers that pass none. */
export const NO_METER: ReadMeter = {
  count() {},
  mark() {},
  snapshot: () => ({ counts: {} }),
  report() {},
};
