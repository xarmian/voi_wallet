import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import { secureStorage } from '@/platform';
import { AppLockSignal } from '@/services/secure/appLockState';
import { WRITE_TIMEOUT_MS } from '@/services/secure/boundedWrites';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import {
  assertPayloadSizeWithinLimit,
  assertValidKeyEnvelopeV2,
  AT_REST_KDF_PARAMS,
  decryptKeyEnvelopeV2WithWrapKey,
  encryptKeyEnvelopeV2,
} from '@/services/secure/envelopeV2';
import { wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { errorKind } from '@/utils/logRedaction';
import { withTimeout } from '@/utils/withTimeout';
import {
  assertUsableSecret,
  LEDGER_CHAT_METHOD,
  ringKeyFromSecret,
  type RingKey,
} from './chatKeys';

const LEDGER_CHAT_STORAGE_KEY = 'voi_ledger_chat_keys';
const VERSION = 1;
const LIMIT = 12;
const RECORD_BYTES = 64;
const hash = (value: string) => sha256(utf8ToBytes(value)).subarray(0, 16);
const generations = new Map<string, number>();
let globalGeneration = 0;
export function ledgerChatKeyGeneration(account: string): number {
  return globalGeneration + (generations.get(bytesToHex(hash(account))) ?? 0);
}

const identity = (account: string, auth: string) =>
  concatBytes(hash(account), hash(auth + '|' + LEDGER_CHAT_METHOD));
const bounded = <T>(operation: Promise<T>) =>
  withTimeout(operation, WRITE_TIMEOUT_MS, () =>
    Error('Ledger chat key cache timed out')
  );

function vaultAvailable(epoch: number, vault: number) {
  return (
    SessionKeyVault.isUnlocked() &&
    SessionKeyVault.currentEpoch() === vault &&
    !wipedSince(epoch)
  );
}

function available(epoch: number, vault: number) {
  return AppLockSignal.isUnlocked() && vaultAvailable(epoch, vault);
}

class StaleLedgerChatKeyCacheError extends Error {}

/** The caller owns the plaintext and must clear it, including on a miss. */
async function load(): Promise<Uint8Array> {
  const raw = await bounded(secureStorage.getItem(LEDGER_CHAT_STORAGE_KEY));
  if (raw === null) return Uint8Array.of(VERSION);
  const env: unknown = JSON.parse(raw);
  assertValidKeyEnvelopeV2(env);
  const wrap = await SessionKeyVault.getWrapKey('ledger-chat-keys', env.salt);
  const bytes = await decryptKeyEnvelopeV2WithWrapKey(env, wrap);
  if (bytes === null) throw new StaleLedgerChatKeyCacheError();
  if (
    bytes[0] !== VERSION ||
    (bytes.length - 1) % RECORD_BYTES !== 0 ||
    bytes.length > 1 + LIMIT * RECORD_BYTES
  ) {
    bytes.fill(0);
    throw Error('Invalid Ledger chat key cache');
  }
  return bytes;
}

// Views share the plaintext buffer so a single fill clears every record.
function records(bytes: Uint8Array) {
  const entries: Uint8Array[] = [];
  for (let i = 1; i < bytes.length; i += RECORD_BYTES)
    entries.push(bytes.subarray(i, i + RECORD_BYTES));
  return entries;
}
const matches = (record: Uint8Array, id: Uint8Array) =>
  id.every((byte, i) => record[i] === byte);

export async function readLedgerChatKey(
  account: string,
  auth: string
): Promise<RingKey | null> {
  const epoch = wipeEpoch();
  const vault = SessionKeyVault.currentEpoch();
  if (!available(epoch, vault)) return null;
  let secret: Uint8Array | undefined;
  try {
    const bytes = await load();
    try {
      if (!available(epoch, vault)) return null;
      const id = identity(account, auth);
      const entry = records(bytes).find((record) => matches(record, id));
      if (!entry) return null;
      secret = Uint8Array.from(entry.subarray(32));
    } finally {
      bytes.fill(0);
    }
    assertUsableSecret(secret);
    return ringKeyFromSecret(secret);
  } catch (error) {
    secret?.fill(0);
    console.warn('Ledger chat key cache read failed', errorKind(error));
    return null;
  }
}

export async function hasLedgerChatKey(
  account: string,
  auth: string
): Promise<boolean> {
  const key = await readLedgerChatKey(account, auth);
  key?.secretKey.fill(0);
  return !!key;
}

let pending = Promise.resolve();
function serialize(action: () => Promise<void>) {
  const task = pending.then(action);
  pending = task.catch(() => {});
  return task;
}

/** Cleanup can run before the app signals unlock. It never returns a key. */
export function pruneStaleLedgerChatKeys(): Promise<void> {
  const epoch = wipeEpoch();
  const vault = SessionKeyVault.currentEpoch();
  return serialize(async () => {
    if (!vaultAvailable(epoch, vault)) return;
    try {
      const bytes = await load();
      bytes.fill(0);
    } catch (error) {
      if (!(error instanceof StaleLedgerChatKeyCacheError)) throw error;
      if (vaultAvailable(epoch, vault))
        await bounded(secureStorage.deleteItem(LEDGER_CHAT_STORAGE_KEY));
    }
  }).catch((error) => {
    console.warn('Ledger chat key cache cleanup failed', errorKind(error));
  });
}

SessionKeyVault.subscribe(() => {
  if (SessionKeyVault.isUnlocked()) void pruneStaleLedgerChatKeys();
});

/** A write replaces one (account, auth) pair. A deletion removes the whole account. */
function update(
  account: string,
  add?: { auth: string; secret: Uint8Array; generation: number }
) {
  const stale = () =>
    add && add.generation !== ledgerChatKeyGeneration(account);
  const epoch = wipeEpoch();
  const vault = SessionKeyVault.currentEpoch();
  return serialize(async () => {
    if (stale() || wipedSince(epoch) || (add && !available(epoch, vault)))
      return;
    let bytes: Uint8Array;
    try {
      bytes = await load();
    } catch (error) {
      console.warn('Ledger chat key cache unavailable', errorKind(error));
      if (!add) {
        if (!wipedSince(epoch))
          await bounded(secureStorage.deleteItem(LEDGER_CHAT_STORAGE_KEY));
        return;
      }
      bytes = Uint8Array.of(VERSION);
    }

    let value: string;
    let plaintext: Uint8Array | undefined;
    try {
      const id = add ? identity(account, add.auth) : hash(account);
      const entries = records(bytes);
      const keep = entries.filter((record) => !matches(record, id));
      if (!add && keep.length === entries.length) return;
      if (wipedSince(epoch)) return;
      const secret = SessionKeyVault.getSecret();
      if (
        secret === null ||
        !available(epoch, vault) ||
        (!add && !keep.length)
      ) {
        bytes.fill(0);
        if (!add)
          await bounded(secureStorage.deleteItem(LEDGER_CHAT_STORAGE_KEY));
        return;
      }
      if (add) assertUsableSecret(add.secret);
      plaintext = concatBytes(
        Uint8Array.of(VERSION),
        ...keep.slice(add ? 1 - LIMIT : 0),
        ...(add ? [id, add.secret] : [])
      );
      bytes.fill(0);
      const env = await encryptKeyEnvelopeV2({
        plaintext,
        secret,
        secretSource: SessionKeyVault.getSecretSource(),
        kdfParams: AT_REST_KDF_PARAMS,
      });
      value = JSON.stringify(env);
      assertPayloadSizeWithinLimit(value, 1);
    } finally {
      bytes.fill(0);
      plaintext?.fill(0);
    }
    if (stale()) return;
    if (available(epoch, vault))
      await bounded(secureStorage.setItem(LEDGER_CHAT_STORAGE_KEY, value));
    else if (!add && !wipedSince(epoch))
      await bounded(secureStorage.deleteItem(LEDGER_CHAT_STORAGE_KEY));
  });
}
export function writeLedgerChatKey(
  account: string,
  auth: string,
  secret: Uint8Array,
  generation: number
): Promise<void> {
  return update(account, { auth, secret, generation });
}
export function forgetLedgerChatKeys(account: string): Promise<void> {
  // Invalidate pending unlocks before the deletion joins the storage queue.
  const id = bytesToHex(hash(account));
  generations.set(id, (generations.get(id) ?? 0) + 1);
  return update(account);
}

export function forgetAllLedgerChatKeys(): Promise<void> {
  // Invalidate outstanding approvals even for accounts with no cached key yet.
  globalGeneration++;
  return serialize(() =>
    bounded(secureStorage.deleteItem(LEDGER_CHAT_STORAGE_KEY))
  );
}
