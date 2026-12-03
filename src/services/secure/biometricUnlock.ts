/**
 * Biometric-unlock orchestration (Wave-2, DOC-137 §3.3/§3.4, PR6)
 *
 * The React-free place where the lock-screen biometric unlock turns a biometric
 * prompt into a populated SessionKeyVault. AuthContext.unlockWithBiometrics
 * calls this and then handles the React state + AppLockSignal; keeping the
 * security-critical work here makes it unit-testable without a React harness.
 * (The onboarding old-PIN step, TASK-509, does not use this: it passes the
 * saved secret to unlockForRestore, which verifies it like a typed PIN before
 * filling the vault, and it clears nothing.)
 *
 * THE FLOW (§3.3): read the biometric-convenience secret behind the OS biometric
 * gate (the `getItemWithAuth` read IS the prompt) → check it against the
 * CURRENT stored PIN credential (`checkBiometricSecretCurrent`) → only if it
 * matches, feed the raw secret into the SAME SessionKeyVault the manual PIN
 * path populates, so a biometric-unlocked session can derive at-rest wrap keys
 * this session (the prerequisite for PR4's v2 keys, which read under
 * pin=undefined via the vault). A secret the credential does not verify at the
 * check (the item missed a secret-change refresh) is not put in the vault:
 * biometrics is turned off and the item deleted (`invalidated`). A check that
 * cannot be made (the credential read fails) changes nothing (`cancelled`).
 * The check does not touch the PIN throttle. It is not ordered against a
 * secret change running at the same moment (that holds the key-mutation
 * mutex, the check only the throttle mutex), so the v2 migration's own
 * credential check stays the guard against an old secret in the vault.
 *
 * THE INVARIANT (§3.4): a biometric / enrollment-change invalidation NEVER
 * requires the mnemonic. expo-secure-store resolves `null` (not a throw) when a
 * `requireAuthentication` item is absent or has been invalidated by an
 * enrollment change / lock removal; we map that to `invalidated`, clear the
 * stale enabled flag, and let the caller fall back to PIN/passphrase entry. A
 * genuine OS-auth failure / user cancel THROWS instead, which we map to
 * `cancelled` so biometrics stays enabled and the user can retry or use the PIN.
 * NEITHER path ever routes to the mnemonic — the key at rest is wrapped by the
 * user-secret scrypt envelope (plain setItem), which survives all enrollment
 * events.
 *
 * SECURITY: never logs the secret or secretSource.
 */

import { AccountSecureStorage } from './AccountSecureStorage';
import { SessionKeyVault } from './SessionKeyVault';

export type BiometricUnlockOutcome =
  /** Vault populated with the recovered secret; the session is unlocked. */
  | { status: 'unlocked' }
  /**
   * Biometrics is off: the enabled flag was already off, the convenience item
   * is gone or was invalidated (enrollment change / lock removal), or it held a
   * secret the current PIN credential does not verify (that item is deleted).
   * The enabled flag has been cleared. Caller falls back to PIN — NEVER the
   * mnemonic (THE INVARIANT, §3.4). Vault is NOT populated.
   */
  | { status: 'invalidated' }
  /**
   * The user cancelled, the OS auth failed, or the secret could not be checked
   * against the PIN credential (its read failed). Biometrics stays enabled;
   * caller falls back to PIN for this attempt. Vault is NOT populated.
   */
  | { status: 'cancelled' };

/**
 * Read the biometric-convenience secret and, if it verifies against the
 * current PIN credential, populate the session vault. Returns a discriminated
 * outcome; performs NO React state or AppLockSignal side effects (the caller
 * owns those).
 */
export async function unlockVaultWithBiometrics(
  prompt: string
): Promise<BiometricUnlockOutcome> {
  // GATE on the PERSISTED enabled-flag BEFORE reading the auth-gated convenience
  // item (Codex P1). The enabled-flag is the read gate for a stale item: a
  // changePin fail-safe disables the PERSISTED flag but does NOT touch
  // AuthContext's in-memory React state, so a stale item behind a false flag
  // must never be read here. AuthContext also guards on its in-memory flag; this
  // persisted check is the authoritative, defense-in-depth gate. If disabled,
  // route to PIN WITHOUT reading the item (no biometric prompt for the item).
  let enabled = false;
  try {
    enabled = await AccountSecureStorage.isBiometricEnabled();
  } catch {
    enabled = false;
  }
  if (!enabled) {
    // Biometrics not (or no longer) enabled — fall back to PIN. Reported as
    // 'invalidated' so the caller reflects the disabled state and routes to PIN;
    // never the mnemonic (THE INVARIANT). No convenience item was read.
    return { status: 'invalidated' };
  }

  let bio: { secret: string; secretSource: 'pin' | 'passphrase' } | null;
  try {
    bio = await AccountSecureStorage.getBiometricSecret(prompt);
  } catch {
    // THROW = user cancelled / OS auth failure (NOT an invalidation, which
    // resolves null). Keep biometrics enabled; fall back to PIN for this attempt.
    return { status: 'cancelled' };
  }

  if (bio === null) {
    // NULL = the auth-gated item is absent or was invalidated by an enrollment
    // change / lock removal. INVARIANT (§3.4): this NEVER requires the mnemonic —
    // clear the stale enabled flag and fall back to PIN/passphrase entry.
    await AccountSecureStorage.setBiometricEnabled(false).catch(() => {});
    return { status: 'invalidated' };
  }

  // Check the secret against the CURRENT PIN credential before it reaches the
  // vault. A secret change commits the new credential before it refreshes this
  // item, so a process death between the two leaves the item holding the old
  // secret while biometrics stays enabled.
  const check = await AccountSecureStorage.checkBiometricSecretCurrent(
    bio.secret
  );
  if (check === 'stale') {
    // The item can never unlock again: turn biometrics off (the flag is the
    // read gate, so it goes first) and drop the item. Fall back to PIN —
    // never the mnemonic (THE INVARIANT).
    await AccountSecureStorage.setBiometricEnabled(false).catch(() => {});
    await AccountSecureStorage.clearBiometricSecret();
    return { status: 'invalidated' };
  }
  if (check !== 'current') {
    // The check could not be made (the credential read failed). Change
    // nothing; fall back to PIN for this attempt.
    return { status: 'cancelled' };
  }

  // Populate the vault synchronously (mirrors the PIN unlock path) so
  // pin=undefined callers and future v2 keys derive wrap keys this session.
  SessionKeyVault.set(bio.secret, bio.secretSource);
  return { status: 'unlocked' };
}
