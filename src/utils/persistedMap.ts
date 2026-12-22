import { storage } from '@/platform';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { redactError } from '@/utils/logRedaction';
import { withTimeout } from '@/utils/withTimeout';

/** How long a reader waits for the stored entries before going on without them. */
export const PERSISTED_MAP_WAIT_MS = 2_000;

export interface PersistedMap {
  /** Merge the stored entries in, once. False when they could not be read. */
  load: () => Promise<boolean>;
  /** Wait for `load`, at most PERSISTED_MAP_WAIT_MS and only the first time. */
  ready: () => Promise<void>;
  /** Write the entries. Calls made before the write starts share it. */
  save: () => Promise<void>;
  /** Back to how a launch starts: nothing in memory, storage as it is. */
  __relaunchForTests: () => void;
}

/**
 * Keeps `entries` in general storage under `key`. Entries set before the stored
 * ones arrive win over them. Nothing here rejects: storage only saves work. A
 * wipe empties the map, and what was read or queued before it is not written
 * after it.
 */
export function persistMap<V>({
  name,
  key,
  entries,
  parse,
  serialize,
  onLoad,
}: {
  /** Names the wipe reset and the log lines. */
  name: string;
  key: string;
  entries: Map<string, V>;
  /** The usable entries of a stored record, oldest first; throws on another shape. */
  parse: (record: unknown) => [string, V][];
  serialize: (entries: ReadonlyMap<string, V>) => unknown;
  onLoad?: () => void;
}): PersistedMap {
  let loading: Promise<boolean> | undefined;
  let waited: Promise<void> | undefined;
  let queued: Promise<void> | undefined;
  let last: Promise<void> = Promise.resolve();
  let writing: Promise<void> | undefined;

  const read = async (): Promise<boolean> => {
    const epoch = wipeEpoch();
    try {
      const raw = await storage.getItem(key);
      if (wipedSince(epoch)) return false;
      if (!raw) return true;
      const stored = parse(JSON.parse(raw));
      const learned = [...entries];
      entries.clear();
      for (const [id, value] of [...stored, ...learned]) entries.set(id, value);
      onLoad?.();
      return true;
    } catch (error) {
      console.warn(`[${name}] could not be read:`, redactError(error));
      return false;
    }
  };
  const load = () => (loading ??= read());

  const ready = () =>
    (waited ??= withTimeout(
      load(),
      PERSISTED_MAP_WAIT_MS,
      () => new Error('storage timed out')
    ).then(
      () => undefined,
      () => console.warn(`[${name}] is slow to read; going on without it`)
    ));

  const write = async (epoch: number, started: () => void): Promise<void> => {
    // The write replaces the record, so the stored entries must be in first.
    await load();
    started();
    if (wipedSince(epoch)) return;
    try {
      writing = storage.setItem(key, JSON.stringify(serialize(entries)));
      await writing;
    } catch (error) {
      console.warn(`[${name}] could not be saved:`, redactError(error));
    } finally {
      writing = undefined;
    }
  };

  const save = (): Promise<void> => {
    const epoch = wipeEpoch();
    if (wipedSince(epoch)) return Promise.resolve();
    if (queued) return queued;
    const run: Promise<void> = last.then(() =>
      write(epoch, () => {
        if (queued === run) queued = undefined;
      })
    );
    queued = run;
    last = run;
    return run;
  };

  registerWipeReset(name, () => {
    entries.clear();
    // The wipe removes the record, so there is nothing left to read.
    loading = Promise.resolve(true);
    waited = Promise.resolve();
    queued = undefined;
    // A write already with storage must land before the sweep.
    last = writing?.catch(() => undefined) ?? Promise.resolve();
    return last;
  });

  return {
    load,
    ready,
    save,
    __relaunchForTests: () => {
      entries.clear();
      loading = undefined;
      waited = undefined;
    },
  };
}
