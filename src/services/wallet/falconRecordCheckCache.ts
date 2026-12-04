/**
 * The session's passed post-quantum record checks (falconRecordCheck.ts):
 * account id -> the address that passed. Kept apart from the check so the
 * session teardown can clear it without loading the wallet service. Holds no
 * key material.
 *
 * The generation moves on every clear (lock and wipe). A check captures it
 * before it reads the key, and a pass is remembered only if no clear happened
 * meanwhile: a check that spans a lock never counts for the next session.
 */
const passed = new Map<string, string>();
let generation = 0;
const listeners = new Set<() => void>();

/** The current generation. Capture it before a check starts. */
export function falconRecordCheckGeneration(): number {
  return generation;
}

/**
 * Remember a pass made under `checkedAt`. Returns false, and remembers
 * nothing, when the checks were cleared after that generation was read.
 */
export function rememberFalconRecordPass(
  id: string,
  address: string,
  checkedAt: number
): boolean {
  if (checkedAt !== generation) return false;
  passed.set(id, address);
  return true;
}

export function falconRecordPassed(id: string, address: string): boolean {
  return passed.get(id) === address;
}

/** Called after every clear. Returns the unsubscribe. */
export function subscribeFalconRecordChecks(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Forget every pass (lock and wipe). */
export function clearFalconRecordChecks(): void {
  passed.clear();
  generation++;
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // A listener's failure must not cut the session teardown short.
    }
  }
}
