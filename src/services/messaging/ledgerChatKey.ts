import algosdk from 'algosdk';
import nacl from 'tweetnacl';
import { sha256 } from '@noble/hashes/sha256';
import { utf8ToBytes } from '@noble/hashes/utils';
import {
  authSignedMessage,
  WRONG_ACCOUNT_COPY,
  type LedgerAuthRequest,
} from '@/services/ledger/authRequest';
import { SIGNING_CANCELED } from '@/services/auth/userRejection';
import { AppLockSignal } from '@/services/secure/appLockState';
import { wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { LedgerAccountError, type LedgerAccountMetadata } from '@/types/wallet';
import { verifyEd25519 } from '@/utils/ed25519';
import { errorKind } from '@/utils/logRedaction';
import {
  deriveLedgerChatKey,
  LEDGER_CHAT_METHOD,
  type RingKey,
} from './chatKeys';
import { newestValidRegistration, readChatKeyRecords } from './chatKeyRecords';
import { MessagingKeyUnavailableError } from './keyRegistry';
import {
  ledgerChatKeyGeneration,
  writeLedgerChatKey,
} from './ledgerChatKeyCache';
import { awaitedRegistration } from './registration';

// These strings and the field order determine the key on every device.
export const LEDGER_CHAT_DOMAIN = 'voi-wallet:chat-key';
export const LEDGER_CHAT_PURPOSE =
  'Create the Voi Wallet chat key for this account. Approve only in Voi Wallet.';
export const LEDGER_CHAT_ACCOUNT_FIELD = 'account';
export const LEDGER_CHAT_PURPOSE_FIELD = 'purpose';
export const LEDGER_CHAT_SCHEME_FIELD = 'scheme';
export const LEDGER_CHAT_SIGNER_FIELD = 'signer';

export class LedgerChatKeyLockedError extends Error {
  constructor() {
    super('Unlock chat with your Ledger to read messages on this device.');
    this.name = 'LedgerChatKeyLockedError';
  }
}
export class LedgerChatKeyMismatchError extends Error {
  constructor() {
    super(
      'Your Ledger gave a different chat key than the one registered for this account. Check that you connected the right Ledger. Nothing was saved.'
    );
    this.name = 'LedgerChatKeyMismatchError';
  }
}
export class LedgerNotDeterministicError extends Error {
  constructor() {
    super(
      "This Ledger gave two different answers to the same request, so it can't hold a chat key. Nothing was saved."
    );
    this.name = 'LedgerNotDeterministicError';
  }
}

export function buildLedgerChatRequest(
  account: string,
  ledger: LedgerAccountMetadata
): LedgerAuthRequest {
  const signer = ledger.address;
  return {
    derivationIndex: ledger.derivationIndex,
    signerPublicKey: algosdk.decodeAddress(signer).publicKey,
    data: utf8ToBytes(
      JSON.stringify({
        [LEDGER_CHAT_ACCOUNT_FIELD]: account,
        [LEDGER_CHAT_PURPOSE_FIELD]: LEDGER_CHAT_PURPOSE,
        [LEDGER_CHAT_SCHEME_FIELD]: LEDGER_CHAT_METHOD,
        [LEDGER_CHAT_SIGNER_FIELD]: signer,
      })
    ),
    domain: LEDGER_CHAT_DOMAIN,
    requestId: new Uint8Array(),
    authData: sha256(utf8ToBytes(LEDGER_CHAT_DOMAIN)),
  };
}

async function registeredKey(account: string, auth: string, epoch: number) {
  try {
    const records = await readChatKeyRecords(account);
    const registered = await newestValidRegistration(
      records,
      auth,
      LEDGER_CHAT_METHOD,
      epoch
    );
    const awaited = awaitedRegistration(account);
    return registered?.pk ?? (awaited?.auth === auth ? awaited.pk : undefined);
  } catch (error) {
    throw new MessagingKeyUnavailableError(error);
  }
}

/** Only an explicit unlock can ask the device. The returned key belongs to the ring. */
export async function requestLedgerChatKey({
  account,
  auth,
  ledger,
  signal,
}: {
  account: string;
  auth: string;
  ledger: LedgerAccountMetadata;
  signal?: AbortSignal;
}): Promise<RingKey> {
  const generation = ledgerChatKeyGeneration(account);
  const epoch = wipeEpoch();
  let locked = !AppLockSignal.isUnlocked();
  const check = () => {
    if (locked || wipedSince(epoch)) throw Error('Your wallet is locked');
    if (signal?.aborted) throw Error(SIGNING_CANCELED);
  };
  check();
  if (ledger.address !== auth)
    throw new LedgerAccountError(WRONG_ACCOUNT_COPY, 'LEDGER_WRONG_ACCOUNT');
  const request = buildLedgerChatRequest(account, ledger);
  let sig1: Uint8Array | undefined;
  let sig2: Uint8Array | undefined;
  let key: RingKey | undefined;
  const unsubscribe = AppLockSignal.subscribe(() => {
    locked ||= !AppLockSignal.isUnlocked();
  });
  try {
    // Keep the signing manager out of cache-only reads.
    const { SecureKeyManager } = await import('@/services/secure/keyManager');
    check();
    try {
      sig1 = await SecureKeyManager.signLedgerChatAuth(ledger, request, signal);
      check();
      if (
        !verifyEd25519(
          authSignedMessage(request.data, request.authData),
          sig1,
          request.signerPublicKey
        )
      )
        throw new LedgerAccountError(
          WRONG_ACCOUNT_COPY,
          'LEDGER_WRONG_ACCOUNT'
        );
      key = deriveLedgerChatKey(sig1, account);
      const registered = await registeredKey(account, auth, epoch);
      check();
      if (registered !== undefined) {
        if (registered !== key.pk) throw new LedgerChatKeyMismatchError();
      } else {
        sig2 = await SecureKeyManager.signLedgerChatAuth(
          ledger,
          request,
          signal,
          'repeat'
        );
        check();
        if (!nacl.verify(sig1, sig2)) throw new LedgerNotDeterministicError();
      }
    } finally {
      sig1?.fill(0);
      sig2?.fill(0);
    }
    check();
    try {
      await writeLedgerChatKey(account, auth, key.secretKey, generation);
    } catch (error) {
      console.warn('Ledger chat key cache write failed', errorKind(error));
    }
    check();
    return key;
  } catch (error) {
    key?.secretKey.fill(0);
    throw error;
  } finally {
    unsubscribe();
  }
}
