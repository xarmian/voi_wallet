import {
  AccountSecureStorage,
  FoundKeyNeedsPinError,
  PinRemovalRefusedError,
} from './AccountSecureStorage';
import { PinRemovedSignal } from './pinRemoved';
import { clearSessionSecurity } from './sessionTeardown';
import { SessionKeyVault } from './SessionKeyVault';
import { MultiAccountWalletService } from '@/services/wallet';
import { reconcileCrossStoreHalfState } from '@/services/wallet/crossStoreReconcile';

export const ORPHAN_PIN_UNVERIFIABLE_MESSAGE =
  "We couldn't verify your wallet's security state. Please restart the app.";

export const STRICT_READ_TIMEOUT_MS = 10_000;

// TASK-413: This bound only releases a submit stuck spinning with Back hidden
// when the store is wedged. Keep it well above a slow but healthy keystore
// read on a loaded low-end device, where 1.5 seconds was too short.
// Abandoning a read is harmless. Never bound mutations (reconcile repairs,
// deletePin) because a late deletePin could race a retry that set a new PIN.
export const withStrictReadTimeout = <T>(promise: Promise<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('orphan PIN strict read timed out')),
      STRICT_READ_TIMEOUT_MS
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });

// TASK-417: onboarding entry points that skip SecuritySetup when a PIN exists
// must handle an orphan PIN too: route to setup, or heal before importing.
// Onboarding history can remain reachable for a real wallet. A PIN is orphaned
// only when there are no accounts at all, including watch/Ledger/remote accounts.
// Strict and bounded; a read failure rejects (callers fail closed).
export async function onboardingNeedsSecuritySetup(): Promise<boolean> {
  if (!(await withStrictReadTimeout(AccountSecureStorage.hasPinStrict()))) {
    return true;
  }
  return (
    (await withStrictReadTimeout(
      MultiAccountWalletService.hasWalletWithAccountsStrict()
    )) === false
  );
}

// TASK-413 DR-1: drain failed-import orphans, then strictly verify no keys remain.
export async function clearOrphanPin(): Promise<void> {
  try {
    if (
      (await withStrictReadTimeout(
        MultiAccountWalletService.hasKeyBearingAccountStrict()
      )) !== false
    ) {
      throw new Error(ORPHAN_PIN_UNVERIFIABLE_MESSAGE);
    }
    // TASK-413: snapshot the index before reconcile too. TASK-415 keeps a
    // failed secret delete indexed, so post alone suffices; pre ∪ post is a
    // second layer should any delete path ever unindex before it verifies.
    const before = await readCandidateIdsStrict();
    const result = await reconcileCrossStoreHalfState({
      dropCompletedCreates: false,
    });
    // A report-only pass (a downgraded write marker) repaired nothing: unverifiable.
    // Unresolved ids were skipped, so their secrets were not verified either.
    if (
      result?.ran !== true ||
      result.reportOnly === true ||
      (result.skippedUnresolved ?? 0) > 0
    ) {
      throw new Error(ORPHAN_PIN_UNVERIFIABLE_MESSAGE);
    }
    // A quarantined key wrapped under this PIN opens only with it, whether or
    // not any index still lists it, so the PIN is kept.
    const pinWrappedFound = await withStrictReadTimeout(
      AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict()
    );
    if (pinWrappedFound === true) throw new FoundKeyNeedsPinError();
    if (pinWrappedFound !== false)
      throw new Error(ORPHAN_PIN_UNVERIFIABLE_MESSAGE);
    const after = await readCandidateIdsStrict();

    // TASK-413: steps 3→4 are not under the key mutex. SecuritySetup's
    // synchronous submit guard is safe here: it guards the only creation path
    // live on this screen. These strict probes refuse on any stored secret;
    // deletePin's under-mutex guard is a second layer that refuses on a stored
    // key or a failed read.
    for (const id of new Set([...before, ...after])) {
      if (
        (await AccountSecureStorage.probeSecretPresenceStrict(id)) !== false
      ) {
        throw new Error(ORPHAN_PIN_UNVERIFIABLE_MESSAGE);
      }
    }
    const deleted = await AccountSecureStorage.deletePin();
    if (deleted !== undefined) {
      throw new Error(ORPHAN_PIN_UNVERIFIABLE_MESSAGE);
    }
  } catch (error) {
    if (error instanceof FoundKeyNeedsPinError) throw error;
    throw new Error(ORPHAN_PIN_UNVERIFIABLE_MESSAGE);
  }

  // Reported before the cleanup, whatever becomes of it: the new PIN can be
  // minutes away, and until then a lock must not ask for the deleted one.
  PinRemovedSignal.notify();

  // TASK-605: the PIN is gone, so the session vault must not keep its secret.
  // Nothing trusts it while no PIN exists, and the next credential commit
  // rotates an unlocked vault, but until then the session would hold a deleted
  // credential. Clearing it leaves the state of a fresh install's setup session
  // (vault empty until the next unlock), which the auth recheck's kept-session
  // guard assumes. Runs first.
  // TASK-413 DR-1: try every cleanup operation even if one fails.
  try {
    clearSessionSecurity();
  } catch {
    console.warn('Failed to clear the session vault during orphan PIN cleanup');
  }
  try {
    await AccountSecureStorage.clearBiometricSecret();
  } catch {
    console.warn(
      'Failed to clear biometric convenience during orphan PIN cleanup'
    );
  }
  try {
    await AccountSecureStorage.setBiometricEnabled(false);
  } catch {
    console.warn('Failed to disable biometrics during orphan PIN cleanup');
  }
}

// Onboarding: true when a PIN exists and a quarantined key is wrapped under
// it, so setup must use that PIN rather than a new one. Read-only and bounded;
// false on any error (clearOrphanPin and setupPin still refuse on their own).
export async function foundAccountsNeedExistingPin(): Promise<boolean> {
  try {
    return (
      (await withStrictReadTimeout(AccountSecureStorage.hasPinStrict())) ===
        true &&
      (await withStrictReadTimeout(
        AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict()
      )) === true
    );
  } catch {
    return false;
  }
}

// Onboarding, for a user who does not know the PIN a found key needs, after
// they confirm: remove the PIN credential and nothing else, as the
// forgotten-PIN restore does (vault emptied first, then the credential, salt
// and throttle record; no secret slot, metadata or biometric item is touched).
// The found keys stay wrapped under the removed PIN. Refuses, changing
// nothing, while the wallet holds a key-bearing account (PinRemovalRefusedError)
// or while that cannot be read. The storage call then decides inside the key
// mutex, reading the wallet blob there itself on every call (a read that
// fails, or a corrupt blob, is an ordinary error and nothing changes). When the
// account list names ids, it also refuses while the blob holds any account of
// a type that may hold a key, and classifies each listed id. A quarantined id (boot reconcile quarantines an orphan secret by
// registry only, so the list can still name the found key) and a listed id with
// no secret are taken off the list before the PIN is removed, so the new PIN's
// setup does not meet them; a key-less wallet account (Ledger, watch, remote
// signer) stays listed; any other id refuses. A read that fails there is an
// ordinary error. The slots and the registry are kept.
export async function removePinKeptForFoundAccounts(): Promise<void> {
  let keyBearing: boolean;
  try {
    keyBearing = await withStrictReadTimeout(
      MultiAccountWalletService.hasKeyBearingAccountStrict()
    );
  } catch {
    throw new Error(ORPHAN_PIN_UNVERIFIABLE_MESSAGE);
  }
  if (keyBearing !== false) {
    throw new PinRemovalRefusedError(
      'The PIN is not removed while accounts hold keys'
    );
  }
  SessionKeyVault.clear();
  await AccountSecureStorage.removeCredentialForForgottenPin({
    allowQuarantinedListed: true,
    readWalletAccounts: async () =>
      (await MultiAccountWalletService.readWalletStrict())?.accounts ?? [],
  });
}

// Strict account-list ∪ journal ids; any read failure or malformed shape throws.
async function readCandidateIdsStrict(): Promise<string[]> {
  const accountIds = await withStrictReadTimeout(
    AccountSecureStorage.readAccountListStrict()
  );
  const journal = await AccountSecureStorage.readPendingCreatesStrict();
  if (
    !Array.isArray(accountIds) ||
    !accountIds.every((id) => typeof id === 'string' && id !== '') ||
    journal === null ||
    typeof journal !== 'object' ||
    Array.isArray(journal) ||
    Object.keys(journal).some((id) => id === '') ||
    !Object.values(journal).every((token) => typeof token === 'string')
  ) {
    throw new Error(ORPHAN_PIN_UNVERIFIABLE_MESSAGE);
  }
  return [...accountIds, ...Object.keys(journal)];
}
