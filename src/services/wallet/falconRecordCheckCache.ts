/**
 * The session's passed post-quantum record checks (falconRecordCheck.ts):
 * account id -> the address that passed. Kept apart from the check so the
 * session teardown can clear it without loading the wallet service. Holds no
 * key material.
 */
const passed = new Map<string, string>();

export function rememberFalconRecordPass(id: string, address: string): void {
  passed.set(id, address);
}

export function falconRecordPassed(id: string, address: string): boolean {
  return passed.get(id) === address;
}

/** Forget every pass (lock and wipe). */
export function clearFalconRecordChecks(): void {
  passed.clear();
}
