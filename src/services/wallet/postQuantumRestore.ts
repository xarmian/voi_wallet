/**
 * Imports what a phrase resolved to (phraseResolve.ts): the standard account,
 * the post-quantum account, or both, in that order. Publishes the
 * restore-result notice, starts the background salt scan for a post-quantum
 * account, and carries out the notice's offers when the user taps them.
 */
import { MultiAccountWalletService } from '@/services/wallet';
import {
  POST_QUANTUM_WALLET_READ_FAILED_COPY,
  postQuantumAddressTakenCopy,
} from '@/services/secure/falcon/postQuantum';
import type { SaltScanHit } from '@/services/secure/falcon/saltScan';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import {
  AccountExistsError,
  AccountType,
  type FalconAccountMetadata,
  type ImportAccountRequest,
  type ImportFalconAccountRequest,
  type NetworkAuthAccount,
} from '@/types/wallet';
import {
  useRestoreNoticeStore,
  type LegacyOffer,
  type OfferState,
  type RestoredActivity,
  type RestoreNotice,
  type RestoreNoticeAccount,
} from '@/store/restoreNoticeStore';
import { redactError } from '@/utils/logRedaction';
import { CHAIN_NETWORKS } from './accountState';
import { addNonCanonicalWatchAccount } from './nonCanonicalWatch';
import type {
  LookupStatus,
  PhraseImportPlan,
  PhraseResolution,
} from './phraseResolve';
import { RekeyedKeyRepairError } from './rekeyedKeyRepairError';
import {
  cancelBackgroundSaltScans,
  startBackgroundSaltScan,
} from './postQuantumScan';

export interface PhraseImporters {
  importStandard: (
    request: ImportAccountRequest
  ) => Promise<{ id: string; address: string }>;
  /** `repaired`: the record was already here and its key was put back. */
  importPostQuantum: (request: ImportFalconAccountRequest) => Promise<{
    account: FalconAccountMetadata;
    publicKey: Uint8Array;
    repaired?: true;
  }>;
  /**
   * Puts the phrase's key back into the rekeyed account that is already at
   * its standard address and owns the key. Null when there is none, or it has
   * its key. Left out where the wallet is still locked while it imports, as in
   * security setup: the repair needs the unlocked vault.
   */
  repairRekeyed?: (request: {
    mnemonic: string;
    backupVerified: boolean;
  }) => Promise<{ address: string } | null>;
}

export interface ImportResolvedPhraseInput {
  plan: PhraseImportPlan;
  mnemonic: string;
  /** The user's name for the account; with both, it names the standard one. */
  label?: string;
  backupVerified: boolean;
  resolution?: PhraseResolution;
  importers: PhraseImporters;
}

export interface ImportResolvedPhraseResult {
  added: RestoreNoticeAccount[];
  alreadyPresent: RestoreNoticeAccount[];
  /** Already in the wallet with an empty key slot; the key was put back. */
  keyRestored: RestoreNoticeAccount[];
  /**
   * Why the post-quantum account wasn't added after the standard one was, or
   * after its key was put back.
   */
  postQuantumFailed?: string;
  /**
   * Why the key of the standard account, already here, wasn't put back when
   * the post-quantum account was added or restored.
   */
  standardKeyFailed?: string;
}

/**
 * The resolve runs on the phrase screen; when the PIN is set on the next
 * screen, the import there reads the facts parked under the phrase's
 * in-memory secret id, and drops them when it releases the phrase. In memory
 * only.
 */
const parked = new Map<string, PhraseResolution>();

export function parkPhraseResolution(
  token: string,
  resolution: PhraseResolution
): void {
  parked.set(token, resolution);
}

export function peekPhraseResolution(
  token: string | undefined
): PhraseResolution | undefined {
  return token === undefined ? undefined : parked.get(token);
}

export function dropPhraseResolution(token: string | undefined): void {
  if (token !== undefined) parked.delete(token);
}

registerWipeReset('phrase-resolutions', () => parked.clear());

function legacyOffer(resolution?: PhraseResolution): LegacyOffer | null {
  const legacy = resolution?.legacy;
  if (!legacy || legacy.status === 'no-state') return null;
  return {
    address: legacy.address,
    status: legacy.status,
    controlsCount: legacy.controls.length,
    added: false,
  };
}

/** The phrase check's facts for each account this import put in the wallet. */
function restoredActivity(
  restored: RestoreNoticeAccount[],
  resolution?: PhraseResolution
): RestoredActivity[] {
  // Without post-quantum support the check reads no network at all.
  if (!resolution || resolution.postQuantumUnavailable) return [];
  const { standard, postQuantum, discoveryFailed } = resolution;
  return restored.flatMap((account) => {
    const check = account.kind === 'standard' ? standard : postQuantum;
    if (check?.address !== account.address) return [];
    const on = (status: LookupStatus) =>
      CHAIN_NETWORKS.filter((n) => check.byNetwork[n].status === status);
    // Accounts rekeyed to the post-quantum account count as its activity, so
    // a failed search for them leaves "none" unknown on every network.
    const noneUnknown = account.kind === 'post-quantum' && discoveryFailed;
    return [
      { account, found: on('state'), none: noneUnknown ? [] : on('no-state') },
    ];
  });
}

const reason = (error: unknown) =>
  error instanceof Error ? error.message : 'Unknown error';

/**
 * Why the post-quantum import found F's address taken: null when the record
 * there is a post-quantum account (it is already present), else an error
 * that names the account that holds the address. A failed read is an error
 * that says the check couldn't finish; no F address to check keeps the
 * duplicate error. Either way it fails closed: nothing is offered.
 */
async function postQuantumTakenError(
  address: string | undefined,
  duplicate: AccountExistsError
): Promise<Error | null> {
  if (!address) return duplicate;
  let type: AccountType | undefined;
  try {
    const wallet = await MultiAccountWalletService.readWalletStrict();
    type = wallet?.accounts.find((a) => a.address === address)?.type;
  } catch {
    return new Error(POST_QUANTUM_WALLET_READ_FAILED_COPY);
  }
  if (type === AccountType.FALCON) return null;
  return type ? new Error(postQuantumAddressTakenCopy(type)) : duplicate;
}

/**
 * Imports the accounts `plan` names. An account already in the wallet is
 * reported, not refused, unless every planned account is already here (then
 * AccountExistsError, the existing duplicate copy). An account already here
 * whose key the import put back is reported as a key restored, a success with
 * no salt scan. A post-quantum failure after the standard account was added,
 * or its key put back, is a partial success. So is a standard key that was
 * refused, with none added, when the post-quantum account is then added or
 * restored; if that one is a duplicate, the refusal is thrown. Any other
 * failure is thrown.
 */
export async function importResolvedPhrase(
  input: ImportResolvedPhraseInput
): Promise<ImportResolvedPhraseResult> {
  const { plan, mnemonic, label, backupVerified, resolution, importers } =
    input;
  const epoch = wipeEpoch();
  const added: RestoreNoticeAccount[] = [];
  const alreadyPresent: RestoreNoticeAccount[] = [];
  const keyRestored: RestoreNoticeAccount[] = [];
  let postQuantumFailed: string | undefined;
  let standardKeyRefusal: RekeyedKeyRepairError | undefined;
  let falcon:
    { account: FalconAccountMetadata; publicKey: Uint8Array } | undefined;
  let postQuantumInWallet = false;

  if (plan !== 'post-quantum') {
    try {
      const account = await importers.importStandard({
        type: AccountType.STANDARD,
        mnemonic,
        label,
        backupVerified,
      });
      added.push({ kind: 'standard', address: account.address });
    } catch (error) {
      if (!(error instanceof AccountExistsError)) throw error;
      try {
        const repaired = await importers.repairRekeyed?.({
          mnemonic,
          backupVerified,
        });
        (repaired ? keyRestored : alreadyPresent).push({
          kind: 'standard',
          address: repaired?.address ?? resolution?.standard.address ?? '',
        });
      } catch (repairError) {
        // Only a refusal leaves the post-quantum account to import: after an
        // unconfirmed key write, nothing else is started.
        if (
          plan !== 'both' ||
          !(repairError instanceof RekeyedKeyRepairError) ||
          repairError.outcome !== 'refused'
        ) {
          throw repairError;
        }
        standardKeyRefusal = repairError;
      }
    }
  }

  if (plan !== 'standard') {
    try {
      const imported = await importers.importPostQuantum({
        mnemonic,
        // With both, the name goes to the standard account; this one gets
        // the numbered post-quantum default.
        label: plan === 'both' ? undefined : label,
        backupVerified,
      });
      postQuantumInWallet = true;
      const entry: RestoreNoticeAccount = {
        kind: 'post-quantum',
        address: imported.account.address,
      };
      // A record that was already here keeps its scan summary: none started.
      if (imported.repaired) {
        keyRestored.push(entry);
      } else {
        falcon = imported;
        added.push(entry);
      }
    } catch (error) {
      // Already present only when the record at F is a post-quantum one; a
      // watch account (say) at F holds no key, so it is a failure.
      const failure =
        error instanceof AccountExistsError
          ? await postQuantumTakenError(resolution?.postQuantum?.address, error)
          : error;
      if (failure === null) {
        postQuantumInWallet = true;
        alreadyPresent.push({
          kind: 'post-quantum',
          address: resolution?.postQuantum?.address ?? '',
        });
      } else if (added.length + keyRestored.length > 0) {
        postQuantumFailed = reason(failure);
      } else if (!(failure instanceof AccountExistsError)) {
        throw failure;
      }
      // Else nothing was added: refused below.
    }
  }

  if (added.length + keyRestored.length === 0) {
    throw (
      standardKeyRefusal ??
      new AccountExistsError('Account already exists in wallet')
    );
  }

  const result: ImportResolvedPhraseResult = {
    added,
    alreadyPresent,
    keyRestored,
    postQuantumFailed,
    standardKeyFailed: standardKeyRefusal?.message,
  };
  const notice: RestoreNotice = {
    source: 'phrase',
    ...result,
    postQuantumUnavailable: resolution?.postQuantumUnavailable ?? false,
    activity: restoredActivity([...added, ...keyRestored], resolution),
    // Offered once the account they're rekeyed to is in the wallet, so the
    // import can sign for them.
    rekeyedOffers: postQuantumInWallet
      ? (resolution?.rekeyedOffers ?? []).map((account) => ({
          account,
          state: 'offered' as OfferState,
        }))
      : [],
    legacy: legacyOffer(resolution),
    scans: [],
  };
  // A wipe removed what was added: nothing to show or scan.
  if (wipedSince(epoch)) return result;
  const store = useRestoreNoticeStore.getState();
  // The notice this replaces leaves its scans nowhere to report, so they
  // stop. A restore that starts a scan also stops a background re-run (which
  // shows nothing while it runs), which would otherwise run alongside it, past
  // the per-network request limit; one that starts none leaves a re-run alone.
  if (store.notice || falcon) cancelBackgroundSaltScans();
  store.publish(notice);

  if (falcon) {
    void startBackgroundSaltScan({
      accountId: falcon.account.id,
      address: falcon.account.address,
      salt: falcon.account.salt,
      publicKey: falcon.publicKey,
      source: 'phrase',
    }).catch(() => {});
  }

  return result;
}

function setOfferState(address: string, state: OfferState): void {
  useRestoreNoticeStore.getState().update((notice) => ({
    ...notice,
    rekeyedOffers: notice.rekeyedOffers.map((o) =>
      o.account.address === address ? { ...o, state } : o
    ),
  }));
}

/** Imports an account rekeyed to the restored post-quantum account. */
export async function addRekeyedOffer(
  offer: NetworkAuthAccount
): Promise<boolean> {
  setOfferState(offer.address, 'adding');
  try {
    await MultiAccountWalletService.importAuthAccount({
      authAccount: offer,
      label: `Auth Account (${offer.networkName})`,
    });
  } catch (error) {
    if (!(error instanceof AccountExistsError)) {
      console.warn('Could not add the rekeyed account:', redactError(error));
      setOfferState(offer.address, 'failed');
      return false;
    }
  }
  setOfferState(offer.address, 'added');
  return true;
}

/** Adds the Pera Wallet 7.1.0 address of the phrase as a watch account. */
export async function addLegacyWatch(): Promise<boolean> {
  const legacy = useRestoreNoticeStore.getState().notice?.legacy;
  if (!legacy || legacy.status !== 'state' || !legacy.address || legacy.added)
    return false;
  try {
    await addNonCanonicalWatchAccount(legacy.address, {
      origin: 'pera-7.1.0',
    });
  } catch (error) {
    if (!(error instanceof AccountExistsError)) {
      console.warn('Could not add the watch account:', redactError(error));
      return false;
    }
  }
  useRestoreNoticeStore
    .getState()
    .update((notice) =>
      notice.legacy
        ? { ...notice, legacy: { ...notice.legacy, added: true } }
        : notice
    );
  return true;
}

/** Adds a salt-scan hit as a watch account. */
export async function addScanHitWatch(
  accountId: string,
  hit: SaltScanHit
): Promise<boolean> {
  try {
    await addNonCanonicalWatchAccount(hit.address, {
      origin: 'salt-scan',
      salt: hit.salt,
    });
  } catch (error) {
    if (!(error instanceof AccountExistsError)) {
      console.warn('Could not add the watch account:', redactError(error));
      return false;
    }
  }
  useRestoreNoticeStore.getState().update((notice) => ({
    ...notice,
    scans: notice.scans.map((s) =>
      s.accountId === accountId && !s.addedHits.includes(hit.address)
        ? { ...s, addedHits: [...s.addedHits, hit.address] }
        : s
    ),
  }));
  return true;
}
