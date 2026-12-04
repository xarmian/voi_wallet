/**
 * Post-quantum (Falcon) accounts: the refusal error and the user copy shared
 * by the paths that can't serve them yet. A post-quantum account holds 32
 * bytes of Falcon entropy, not an ed25519 key, so every path that would hand a
 * stored key to ed25519 code (signing, key export, pairing proofs, messaging,
 * rekey metadata) refuses it by type before any key is read.
 */
import { AccountType } from '@/types/wallet';

export const POST_QUANTUM_SEND_COPY =
  "Sending from post-quantum accounts isn't enabled yet";
export const POST_QUANTUM_KEY_EXPORT_COPY =
  "Post-quantum accounts can't export a private key";
export const POST_QUANTUM_MESSAGING_COPY =
  "Messaging isn't available for post-quantum accounts";
export const POST_QUANTUM_REKEY_COPY =
  "Post-quantum accounts can't be rekeyed yet";
export const POST_QUANTUM_UNAVAILABLE_COPY =
  "This device can't use post-quantum accounts.";
export const POST_QUANTUM_NEEDS_PIN_COPY = 'Set a PIN first';
/** This build can't restore a post-quantum account from its phrase. */
export const POST_QUANTUM_PHRASE_RESTORE_COPY =
  "This app can't restore a post-quantum account from its phrase yet. Keep a file backup too (Settings > Backup Wallet).";
/**
 * The delete warning for a post-quantum account. Its phrase can't restore it
 * here yet, so the warning asks about a file backup, not the phrase.
 */
export const POST_QUANTUM_DELETE_TITLE = 'Back up this account to a file first';
export const postQuantumDeleteBody = (accountName: string): string =>
  `Deleting ${accountName} removes its post-quantum key from this device. For now this app can restore a post-quantum account only from a file backup (Settings > Backup Wallet); its recovery phrase alone isn't enough yet.`;

/** Receive is blocked with this copy for each failed record check. */
export const FALCON_RECORD_CHECK_COPY = {
  mismatch:
    "Don't send funds to this account. Its key doesn't match its address.",
  missing: "This account's key isn't on this device. Don't send funds to it.",
  unreadable:
    "Couldn't check this account's key. Unlock the app and try again.",
  unavailable: POST_QUANTUM_UNAVAILABLE_COPY,
} as const;

/** A post-quantum account can't take this path (yet). */
export class PostQuantumUnsupportedError extends Error {
  constructor(message: string = POST_QUANTUM_SEND_COPY) {
    super(message);
    this.name = 'PostQuantumUnsupportedError';
  }
}

/** True only for a post-quantum record (a positive check). */
export function isPostQuantumRecord(
  account: { type?: AccountType | string } | null | undefined
): boolean {
  return account?.type === AccountType.FALCON;
}
