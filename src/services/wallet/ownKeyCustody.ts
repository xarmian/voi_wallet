import { NETWORK_REGISTRY } from '@/services/network/config';
import {
  AccountMetadata,
  AccountType,
  FalconAccountMetadata,
  LedgerAccountMetadata,
  RekeyedAccountMetadata,
  RemoteSignerAccountMetadata,
  StandardAccountMetadata,
} from '@/types/wallet';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { NetworkService } from '@/services/network';
import { keyBelongsToAddress } from '@/utils/keyIdentity';
import { whenFalconReady } from '@/services/secure/falcon/falconReady';
import { deriveFalcon } from '@/services/secure/falcon/falconKeys';

/** The record types that can carry the account's own secret. */
export type OwnKeyAccount = StandardAccountMetadata | RekeyedAccountMetadata;

export function isOwnKeyType(
  account: AccountMetadata
): account is OwnKeyAccount {
  return (
    account.type === AccountType.STANDARD ||
    account.type === AccountType.REKEYED
  );
}

/**
 * Whether this device holds the account's OWN secret (TASK-425 U2), with a
 * probe error kept distinct from absence. A STANDARD record is its key by
 * definition (a missing one is a phantom the boot reconcile prunes), so only a
 * REKEYED record, which keeps its original key or not (TASK-419), is probed.
 * Presence is not proof the key is readable or is this address's: every path
 * that uses the key still reads it and checks keyBelongsToAddress.
 */
export async function probeOwnKey(
  account: AccountMetadata
): Promise<'present' | 'absent' | 'unresolved'> {
  if (account.type === AccountType.STANDARD) return 'present';
  if (account.type !== AccountType.REKEYED) return 'absent';
  try {
    return (await AccountSecureStorage.probeSecretPresenceStrict(account.id))
      ? 'present'
      : 'absent';
  } catch {
    return 'unresolved';
  }
}

/** probeOwnKey, failing closed: an unresolved probe is not custody. */
export async function holdsOwnKey(account: AccountMetadata): Promise<boolean> {
  return (await probeOwnKey(account)) === 'present';
}

/** The accounts whose own secret this device holds, in input order. */
export async function filterOwnKeyAccounts(
  accounts: readonly AccountMetadata[]
): Promise<OwnKeyAccount[]> {
  const held = await Promise.all(accounts.map(holdsOwnKey));
  return accounts.filter((account, i): account is OwnKeyAccount => held[i]);
}

/**
 * The software record that signs AS `address` when it is a rekey authority:
 * the record at that address whose own secret this device holds (TASK-425 U3).
 * A rekey authority signs with its own key whatever its own rekey state, so a
 * retained REKEYED key qualifies. After U4 an undone rekey stays REKEYED, so a
 * STANDARD-only lookup would strand every account rekeyed to it.
 */
export async function findOwnKeySigner(
  address: string,
  accounts: readonly AccountMetadata[]
): Promise<OwnKeyAccount | undefined> {
  const target = address.toUpperCase();
  for (const account of accounts) {
    if (
      account.address.toUpperCase() === target &&
      (await holdsOwnKey(account))
    ) {
      return account as OwnKeyAccount;
    }
  }
  return undefined;
}

export function findLedgerSigner(
  address: string,
  accounts: readonly AccountMetadata[]
): LedgerAccountMetadata | undefined {
  const target = address.toUpperCase();
  return accounts.find(
    (account): account is LedgerAccountMetadata =>
      account.type === AccountType.LEDGER &&
      account.address.toUpperCase() === target
  );
}

/**
 * The post-quantum record that signs AS `address`: a FALCON record at that
 * address (a positive type check, case-insensitive). No key is probed: a
 * Falcon slot holds entropy, which no ed25519 helper here may read, and the
 * signer checks the entropy against the record when it signs.
 */
export function findFalconSigner(
  address: string,
  accounts: readonly AccountMetadata[]
): FalconAccountMetadata | undefined {
  const target = address.toUpperCase();
  return accounts.find(
    (account): account is FalconAccountMetadata =>
      account.type === AccountType.FALCON &&
      account.address.toUpperCase() === target
  );
}

function findAirgapSigner(
  address: string,
  accounts: readonly AccountMetadata[]
): RemoteSignerAccountMetadata | undefined {
  const target = address.toUpperCase();
  return accounts.find(
    (account): account is RemoteSignerAccountMetadata =>
      account.type === AccountType.REMOTE_SIGNER &&
      account.address.toUpperCase() === target
  );
}

/** The record that signs AS a rekey authority, and how. */
export type AuthoritySigner =
  | { kind: 'falcon'; account: FalconAccountMetadata }
  | { kind: 'ledger'; account: LedgerAccountMetadata }
  | { kind: 'own-key'; account: OwnKeyAccount }
  | { kind: 'airgap'; account: RemoteSignerAccountMetadata };

/**
 * What signs for a rekey authority, ignoring case in the address: the one
 * lookup behind the signing route and getSigningInfo. Falcon comes first, so
 * its entropy never reaches the Ledger or own-key lookups; airgap comes last,
 * for a key that is only on another device.
 */
export async function findAuthoritySigner(
  address: string,
  accounts: readonly AccountMetadata[]
): Promise<AuthoritySigner | undefined> {
  const falcon = findFalconSigner(address, accounts);
  if (falcon) return { kind: 'falcon', account: falcon };
  const ledger = findLedgerSigner(address, accounts);
  if (ledger) return { kind: 'ledger', account: ledger };
  const ownKey = await findOwnKeySigner(address, accounts);
  if (ownKey) return { kind: 'own-key', account: ownKey };
  const airgap = findAirgapSigner(address, accounts);
  if (airgap) return { kind: 'airgap', account: airgap };
  return undefined;
}

/**
 * Whether this device holds a usable key for a post-quantum record, read now:
 * its slot is read back (uncached, with no side effects) and must re-derive
 * the record's own address. The upgrade and the rekey guards admit a
 * post-quantum rekey target only through this. Any failure, a device that
 * can't use post-quantum keys, or a record of another type is not custody.
 */
export async function holdsUsableFalconKey(
  account: AccountMetadata
): Promise<boolean> {
  if (account.type !== AccountType.FALCON) return false;
  try {
    if (!(await whenFalconReady())) return false;
    const slot = await AccountSecureStorage.inspectSecretSlot(
      account.id,
      account.address,
      'falcon'
    );
    return slot.state === 'key-matches';
  } catch {
    return false;
  }
}

/**
 * Whether a post-quantum record's slot holds nothing, read now (uncached, with
 * no side effects) from the presence of its stored items alone: nothing is
 * decrypted and no key is derived. Empty is the only state its key can be put
 * back into; the repair itself checks the slot fully before writing. Any
 * failure, a device that can't use post-quantum keys, or a record of another
 * type reads as false.
 */
export async function falconSlotIsEmpty(
  account: AccountMetadata
): Promise<boolean> {
  if (account.type !== AccountType.FALCON) return false;
  try {
    if (!(await whenFalconReady())) return false;
    return await AccountSecureStorage.secretSlotItemsAbsent(account.id);
  } catch {
    return false;
  }
}

// Whether the post-quantum key derived from the key of the account at one
// address has exactly another address, for each pair compared this session.
// A key belonging to an address is fixed by it, so the answer can't change.
// Only public addresses and the boolean are kept: never a key, entropy or a
// derived key. Only a comparison actually made is kept, never a failure to
// make one. After a wipe (the secure reset generation moving, or its window
// open) no answer is used again: the map is cleared on its next use, so until
// then the wiped wallet's public address pairs stay in memory, never stored.
const postQuantumDerivations = new Map<string, boolean>();
let postQuantumDerivationsGeneration: number = NaN;

/** The answers, dropped first if a wipe has run since; null while one runs. */
function derivationAnswers(): Map<string, boolean> | null {
  const generation = AccountSecureStorage.getResetGeneration();
  if (generation !== postQuantumDerivationsGeneration) {
    postQuantumDerivations.clear();
    postQuantumDerivationsGeneration = generation;
  }
  // NaN is the wipe window: nothing is read or kept while it is open.
  return Number.isNaN(generation) ? null : postQuantumDerivations;
}

const derivationKey = (sourceAddress: string, address: string): string =>
  `${sourceAddress} ${address}`;

/**
 * What ownKeyDerivesPostQuantumAddress found for the account at
 * `sourceAddress` and `address` this session, or undefined if it hasn't
 * compared them. Reads nothing from storage.
 */
export function knownPostQuantumDerivation(
  sourceAddress: string,
  address: string
): boolean | undefined {
  return derivationAnswers()?.get(derivationKey(sourceAddress, address));
}

/**
 * Whether the post-quantum key derived from this account's own key (the
 * entropy its 25-word phrase encodes) has exactly `address`. The key is read
 * as holdsUsableOwnKey reads it (behind the unlocked vault), must belong to
 * the account, and is zeroed with the entropy copy. One Falcon keygen, the
 * first time only: the answer is kept for the session (see
 * knownPostQuantumDerivation). A kept no reads no key; a kept yes still needs
 * the key to read and belong to the account. Any failure, or a device that
 * can't use post-quantum keys, reads as false and is not kept.
 */
export async function ownKeyDerivesPostQuantumAddress(
  account: AccountMetadata,
  address: string
): Promise<boolean> {
  if (!isOwnKeyType(account)) return false;
  let secretKey: Uint8Array | null = null;
  let entropy: Uint8Array | null = null;
  try {
    if (!(await whenFalconReady())) return false;
    const key = derivationKey(account.address, address);
    const answers = derivationAnswers();
    const generation = postQuantumDerivationsGeneration;
    const known = answers?.get(key);
    if (known === false) return false;
    secretKey = await AccountSecureStorage.getPrivateKey(account.id);
    if (!keyBelongsToAddress(secretKey, account.address)) return false;
    if (known === true) return true;
    entropy = secretKey.slice(0, 32);
    const derives = deriveFalcon(entropy).address === address;
    // Kept only if no wipe started or ran while the key was read.
    if (
      answers &&
      derivationAnswers() !== null &&
      postQuantumDerivationsGeneration === generation
    ) {
      answers.set(key, derives);
    }
    return derives;
  } catch {
    return false;
  } finally {
    secretKey?.fill(0);
    entropy?.fill(0);
  }
}

/**
 * holdsOwnKey for an irreversible hand-over of authority TO this key (a rekey
 * target, or removing a rekey back to the account itself). A presence probe
 * also reads a keyless legacy blob as present, so a REKEYED record qualifies
 * only once its key reads and belongs to its address (TASK-425 U3 hunter
 * review). originalOwner is not enough: it can outlive the key (U4). Any
 * failure is not custody.
 */
export async function holdsUsableOwnKey(
  account: AccountMetadata
): Promise<boolean> {
  if (!(await holdsOwnKey(account))) return false;
  if (account.type === AccountType.STANDARD) return true;
  let key: Uint8Array | null = null;
  try {
    key = await AccountSecureStorage.getPrivateKey(account.id);
    return keyBelongsToAddress(key, account.address);
  } catch {
    return false;
  } finally {
    key?.fill(0);
  }
}

/** The accounts holdsUsableOwnKey admits, in input order. */
export async function filterUsableOwnKeyAccounts(
  accounts: readonly AccountMetadata[]
): Promise<OwnKeyAccount[]> {
  const ok = await Promise.all(accounts.map(holdsUsableOwnKey));
  return accounts.filter((account, i): account is OwnKeyAccount => ok[i]);
}

/** findOwnKeySigner under holdsUsableOwnKey. */
export async function findUsableOwnKey(
  address: string,
  accounts: readonly AccountMetadata[]
): Promise<OwnKeyAccount | undefined> {
  const target = address.toUpperCase();
  for (const account of accounts) {
    if (
      account.address.toUpperCase() === target &&
      (await holdsUsableOwnKey(account))
    ) {
      return account as OwnKeyAccount;
    }
  }
  return undefined;
}

/**
 * Airgap transfer hands the account's own key to the signer and converts the
 * record to REMOTE_SIGNER, so that key must be the account's authority. Any
 * record qualifies only while chain state shows no rekey on any mainnet: a
 * REKEYED one once its rekey is undone, and a STANDARD one too, because the
 * persisted type can lag the chain (a rekey made elsewhere, or one that was
 * still pending when the app finished and landed later, TASK-452). A lookup
 * error fails closed. (TASK-425 U2 hunter review.) `fresh` bypasses the
 * rekey-info cache; the destructive convert passes it, so a cached "not
 * rekeyed" can't authorize deleting the key (U2 Codex confirm).
 */
export async function canTransferOwnKey(
  account: AccountMetadata,
  { fresh = false }: { fresh?: boolean } = {}
): Promise<boolean> {
  if (!(await holdsOwnKey(account))) return false;
  try {
    // Mainnets only, whatever "Show test networks" says: a rekey on a test
    // network guards no real funds, and a test node outage must not refuse.
    for (const { id: networkId } of NETWORK_REGISTRY.filter(
      (cfg) => cfg.kind === 'mainnet'
    )) {
      const info = await NetworkService.getInstance(
        networkId
      ).getAccountRekeyInfo(account.address, true, fresh);
      if (info.isRekeyed) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** The accounts canTransferOwnKey admits, in input order. */
export async function filterTransferableAccounts(
  accounts: readonly AccountMetadata[]
): Promise<OwnKeyAccount[]> {
  const ok = await Promise.all(
    accounts.map((account) => canTransferOwnKey(account))
  );
  return accounts.filter((account, i): account is OwnKeyAccount => ok[i]);
}

/** What an airgap signer can sign for: its own keys plus Ledger accounts. */
export async function filterAirgapSignableAccounts(
  accounts: readonly AccountMetadata[]
): Promise<(OwnKeyAccount | LedgerAccountMetadata)[]> {
  const own = new Set((await filterOwnKeyAccounts(accounts)).map((a) => a.id));
  return accounts.filter(
    (account): account is OwnKeyAccount | LedgerAccountMetadata =>
      own.has(account.id) || account.type === AccountType.LEDGER
  );
}
