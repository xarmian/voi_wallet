/**
 * Post-quantum (Falcon) accounts: the refusal error and the user copy shared
 * by the paths that can't serve them yet. A post-quantum account holds 32
 * bytes of Falcon entropy, not an ed25519 key, so every path that would hand a
 * stored key to ed25519 code (signing, key export, pairing proofs, messaging,
 * rekey metadata) refuses it by type before any key is read.
 */
import { AccountType } from '@/types/wallet';

/** The default refusal: a path that doesn't opt in to post-quantum signing. */
export const POST_QUANTUM_UNSUPPORTED_COPY =
  "This action isn't available for post-quantum accounts";
export const POST_QUANTUM_WALLETCONNECT_COPY =
  "WalletConnect signing isn't available for post-quantum accounts yet.";
export const POST_QUANTUM_SWAP_COPY =
  "Swaps aren't available for post-quantum accounts yet.";
export const POST_QUANTUM_CLAIM_COPY =
  "Claims aren't available for post-quantum accounts yet.";
/**
 * A post-quantum record that is itself rekeyed on chain: this version never
 * rekeys one, so the chain state wasn't made here and isn't signed for.
 */
export const POST_QUANTUM_REKEYED_ON_CHAIN_COPY =
  "This post-quantum account is rekeyed on chain to another account, and this version can't sign for it";
export const POST_QUANTUM_KEY_EXPORT_COPY =
  "Post-quantum accounts can't export a private key";
export const POST_QUANTUM_MESSAGING_COPY =
  "Messaging isn't available for post-quantum accounts";
export const POST_QUANTUM_REKEY_COPY =
  "Post-quantum accounts can't be rekeyed yet";
export const POST_QUANTUM_UNAVAILABLE_COPY =
  "This device can't use post-quantum accounts.";
export const POST_QUANTUM_NEEDS_PIN_COPY = 'Set a PIN first';
/**
 * How to restore one: the Experimental Features screen's Post-quantum
 * accounts toggle (off by default) must be on when the phrase is imported. It
 * is reachable only from Settings, not during onboarding, so on a new device
 * the wallet is set up first. A signer (airgap) device holds no post-quantum
 * account, so the steps don't cover it.
 */
const RESTORE_STEPS =
  'On a new device, set up the wallet first, then turn on Post-quantum accounts in Settings > Experimental Features and import the phrase.';
/**
 * What a post-quantum account's phrase restores: this app restores the
 * post-quantum account from it (with the toggle on); other wallets restore the
 * ed25519 account of the same phrase, which is a different, empty account.
 */
export const POST_QUANTUM_PHRASE_RESTORE_COPY = `This phrase restores a post-quantum account in Voi Wallet. ${RESTORE_STEPS} Other wallets that restore it will show a different, empty account.`;
/** Added to the standard phrase delete warning for a post-quantum account. */
export const POST_QUANTUM_DELETE_NOTE = `Its phrase restores it in Voi Wallet. ${RESTORE_STEPS} Other wallets that restore this phrase will show a different, empty account.`;

/** Phrase restore: the resolve step and its choice. */
export const PHRASE_RESOLVING_COPY =
  'Checking which accounts this phrase controls\u2026';
export const PHRASE_ASK_COULD_NOT_CHECK_COPY =
  "We couldn't check the network, so we can't tell which account this phrase was used for. Choose which to add.";
export const PHRASE_ASK_NO_ACTIVITY_COPY =
  "Neither account this phrase controls has any activity yet, so we can't tell which one you use. Choose which to add.";
export const PHRASE_POST_QUANTUM_UNAVAILABLE_COPY = `${POST_QUANTUM_UNAVAILABLE_COPY} It couldn't check whether this phrase also controls a post-quantum account, so only the standard account was added.`;
export const phrasePartialImportCopy = (why: string): string =>
  `Your standard account was added, but the post-quantum account was not: ${why}`;

const ACCOUNT_TYPE_NAME: Record<AccountType, string> = {
  [AccountType.STANDARD]: 'a standard account',
  [AccountType.WATCH]: 'a watch account',
  [AccountType.REKEYED]: 'a rekeyed account',
  [AccountType.LEDGER]: 'a Ledger account',
  [AccountType.REMOTE_SIGNER]: 'a remote signer account',
  [AccountType.FALCON]: 'a post-quantum account',
};

/** A phrase's post-quantum address is already here as another account. */
export const postQuantumAddressTakenCopy = (type: AccountType): string =>
  `This post-quantum address is already in the wallet as ${ACCOUNT_TYPE_NAME[type] ?? 'another account'}. Remove that account, then import the phrase again.`;

/** Post-quantum support didn't finish its check in time; nothing was added. */
export const PHRASE_FALCON_NOT_READY_COPY =
  'Post-quantum support on this device is still getting ready, so this phrase could not be checked. Nothing was added. Try importing it again in a moment.';

/** The wallet couldn't be read to tell which account holds that address. */
export const POST_QUANTUM_WALLET_READ_FAILED_COPY =
  "Couldn't read this wallet to check the post-quantum address. Try importing the phrase again.";

/** The Pera Wallet 7.1.0 address of a phrase (watch-only). */
export const PERA_LEGACY_FOUND_COPY =
  "This phrase also controls a quantum account created by Pera Wallet 7.1.0. Voi Wallet can watch it but can't sign for it. Pera still signs for it: use Pera to move its funds to a new account.";
export const PERA_LEGACY_COULD_NOT_CHECK_COPY =
  "Couldn't check whether this phrase also controls a quantum account created by Pera Wallet 7.1.0.";
export const PERA_LEGACY_WATCH_LABEL = 'Pera 7.1.0 quantum account';
export const PERA_LEGACY_WATCH_NOTES =
  "Created by Pera Wallet 7.1.0. Pera still signs for it; Voi Wallet can watch it but can't sign for it.";

/** Funds found at a non-canonical salt of a restored post-quantum key. */
export const saltScanWatchLabel = (salt: number): string =>
  `Post-quantum watch (salt ${salt})`;
export const SALT_SCAN_WATCH_NOTES =
  "Found by the restore scan at another salt of a post-quantum key. Voi Wallet can watch it but can't sign for it.";
export const SALT_SCAN_RUNNING_COPY =
  'Checking other post-quantum addresses\u2026';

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
  constructor(message: string = POST_QUANTUM_UNSUPPORTED_COPY) {
    super(message);
    this.name = 'PostQuantumUnsupportedError';
  }
}

/**
 * A Falcon signature costs this many times the network minimum fee: the
 * signed transaction is about 3.3 KB, and the extra minimum fees pay for it.
 * The one place the multiplier lives (a later fee-rule change edits only this).
 */
export const FALCON_FEE_MULTIPLIER = 3n;

/**
 * The transaction's fee is below what a Falcon-signed transaction needs
 * (FALCON_FEE_MULTIPLIER x the network minimum fee). Refused before any key is
 * read; the message names fees only.
 */
export class FalconFeeTooLowError extends Error {
  readonly fee: bigint;
  readonly required: bigint;

  constructor(fee: bigint, required: bigint) {
    super(
      "This transaction's fee is too low for a post-quantum signature. Try again."
    );
    this.name = 'FalconFeeTooLowError';
    this.fee = fee;
    this.required = required;
  }
}

/**
 * A Falcon signing check that refused before any key was read, other than the
 * fee floor: a transaction that isn't decoded or isn't for the queried
 * network, a network fee that couldn't be read, or a signing record that is
 * gone. The message is for the user; nothing about keys is in it.
 */
export class FalconSigningCheckError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FalconSigningCheckError';
  }
}

/** True only for a post-quantum record (a positive check). */
export function isPostQuantumRecord(
  account: { type?: AccountType | string } | null | undefined
): boolean {
  return account?.type === AccountType.FALCON;
}
