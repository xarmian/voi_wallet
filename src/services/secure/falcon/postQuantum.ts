/**
 * Post-quantum (Falcon) accounts: the refusal error and the user copy shared
 * by the paths that can't serve them yet. A post-quantum account holds 32
 * bytes of Falcon entropy, not an ed25519 key, so every path that would hand a
 * stored key to ed25519 code (signing, key export, pairing proofs, rekey
 * metadata) refuses it by type before any key is read.
 */
import { AccountType } from '@/types/wallet';
import type { PostQuantumFeeBlockReason } from '@/services/transactions/pqGroupFees';

/** The default refusal: a path that doesn't opt in to post-quantum signing. */
export const POST_QUANTUM_UNSUPPORTED_COPY =
  "This action isn't available for post-quantum accounts";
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
export const POST_QUANTUM_REKEY_COPY =
  "Post-quantum accounts can't be rekeyed yet";
export const POST_QUANTUM_UNAVAILABLE_COPY =
  "This device can't use post-quantum accounts.";
export const POST_QUANTUM_NEEDS_PIN_COPY = 'Set a PIN first';
/**
 * What a post-quantum account's phrase restores: importing it in this app
 * (during onboarding or from Settings) restores the post-quantum account, on
 * a device that passes the Falcon self-test; other wallets restore the
 * ed25519 account of the same phrase, which is a different, empty account.
 */
export const POST_QUANTUM_PHRASE_RESTORE_COPY =
  'This phrase restores a post-quantum account in Voi Wallet, on a device that supports post-quantum accounts. Other wallets that restore it will show a different, empty account.';
export const REGULAR_ACCOUNT_SUMMARY_COPY =
  'A standard account that works everywhere in the wallet.';
export const POST_QUANTUM_SUMMARY_COPY =
  'Signs with Falcon, a signature scheme designed to resist attacks by future quantum computers.';
/** Added to the standard phrase delete warning for a post-quantum account. */
export const POST_QUANTUM_DELETE_NOTE =
  'Its phrase restores it in Voi Wallet, on a device that supports post-quantum accounts. Other wallets that restore this phrase will show a different, empty account.';

/** Phrase restore: the resolve step and its choice. */
export const PHRASE_RESOLVING_COPY =
  'Checking which accounts this phrase controls\u2026';
export const PHRASE_ASK_COULD_NOT_CHECK_COPY =
  "We couldn't check the network, so we can't tell which account this phrase was used for. Choose which to add.";
export const PHRASE_ASK_NO_ACTIVITY_COPY =
  "Neither account this phrase controls has any activity yet, so we can't tell which one you use. Choose which to add.";
export const PHRASE_POST_QUANTUM_UNAVAILABLE_COPY = `${POST_QUANTUM_UNAVAILABLE_COPY} It couldn't check whether this phrase also controls a post-quantum account, so only the standard account was checked.`;
/** `keyRestored`: the standard account was here, and its key was put back. */
export const phrasePartialImportCopy = (
  why: string,
  keyRestored = false
): string =>
  `${keyRestored ? 'The key for your standard account' : 'Your standard account'} was added, but the post-quantum account was not: ${why}`;
export const phraseStandardKeyFailedCopy = (why: string): string =>
  `Your post-quantum account is in this wallet, but the key for your standard account was not added: ${why}`;

/** What a phrase import reports, as the import result and the notice hold it. */
interface PhraseImportOutcome {
  added: readonly { kind: 'standard' | 'post-quantum' }[];
  keyRestored?: readonly { kind: 'standard' | 'post-quantum' }[];
  postQuantumFailed?: string;
  standardKeyFailed?: string;
}

/** The text for a phrase import that did only part of its plan; else null. */
export function phrasePartialResultCopy(
  result: PhraseImportOutcome
): string | null {
  if (result.standardKeyFailed) {
    return phraseStandardKeyFailedCopy(result.standardKeyFailed);
  }
  if (!result.postQuantumFailed) return null;
  return phrasePartialImportCopy(
    result.postQuantumFailed,
    result.keyRestored?.some((a) => a.kind === 'standard')
  );
}

/** The success text when onlyStandardKeyRestored. */
export const PHRASE_STANDARD_RESTORED_COPY =
  'The key for this account was added.';

/** All the import did was put the standard account's key back. */
export function onlyStandardKeyRestored(result: PhraseImportOutcome): boolean {
  const restored = result.keyRestored ?? [];
  return (
    result.added.length === 0 &&
    restored.length === 1 &&
    restored[0].kind === 'standard'
  );
}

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

/**
 * Validation of a rekey on an account rekeyed to `authAddress`, when a record
 * at that address is in the wallet but can't sign: a post-quantum key whose
 * key isn't usable, a watch account, or any other record without a usable key.
 */
export const controllerCantSignCopy = (
  authAddress: string,
  type: AccountType
): string => {
  const short = `${authAddress.slice(0, 8)}...`;
  if (type === AccountType.FALCON) {
    return `Account is rekeyed to ${short}, a post-quantum key in this wallet, but it can't sign on this device right now. Its key may be missing or not match, or post-quantum keys may not be available on this device.`;
  }
  if (type === AccountType.WATCH) {
    return `Account is rekeyed to ${short}, which is in this wallet only as a watch account, so it can't sign.`;
  }
  return `Account is rekeyed to ${short}, which is in this wallet but has no usable key on this device, so it can't sign.`;
};

/**
 * A post-quantum key create or restore that left nothing written: refused
 * before any write, or a slot write that was rejected and read back empty
 * (the repair's 'skipped'). Its message says why. A restore passes it on
 * unchanged, while every other
 * failure is reported from the wallet state read after it. Its name stays
 * 'Error': the create's shared checks throw it on the upgrade path too, which
 * reads it as before.
 */
export class PostQuantumRefusedError extends Error {}

/**
 * A post-quantum key restore wrote the key into its slot, then read the slot
 * back as not this key, or couldn't read it: what the slot holds is not known
 * to be this key. A restore reports it as unconfirmed, never from the slot's
 * presence.
 */
export class PostQuantumRepairUnconfirmedError extends Error {}

/** Restoring a post-quantum key: refused before anything was written. */
export const POST_QUANTUM_REPAIR_SLOT_OCCUPIED_COPY =
  "This wallet already holds a different post-quantum key for that address, or one it can't read, so it wasn't replaced. Nothing was changed. To sign for this account, restore its recovery phrase in a wallet that supports post-quantum keys.";
export const POST_QUANTUM_REPAIR_RECORD_INCOMPLETE_COPY =
  "The post-quantum account at that address isn't fully saved in this wallet, so its key can't be put back. Nothing was changed. To sign for this account, restore its recovery phrase in a wallet that supports post-quantum keys.";
export const POST_QUANTUM_REPAIR_CHANGED_COPY =
  'The account at that post-quantum address changed. Nothing was changed. Try again.';
export const POST_QUANTUM_REPAIR_SKIPPED_COPY =
  "The post-quantum key couldn't be restored right now. Nothing was changed. Try again. If this keeps happening, close and reopen the app.";
export const POST_QUANTUM_REPAIR_LOCKED_COPY =
  'The app locked while the post-quantum key was being checked. Nothing was changed. Unlock the app and try again.';
export const POST_QUANTUM_REPAIR_BUSY_COPY =
  "This post-quantum key is being changed right now, so it wasn't restored. Nothing was changed. Try again in a moment.";
export const POST_QUANTUM_REPAIR_TWO_RECORDS_COPY =
  "Two accounts in this wallet share that post-quantum address, so its key can't be restored there. Nothing was changed.";
export const POST_QUANTUM_REPAIR_WATCH_CHANGED_COPY =
  "The watch account at that address changed, or now holds its own key, so it wasn't replaced. Nothing was changed.";
/** A record of another kind sits at the address the key would restore to. */
export const postQuantumRepairTakenCopy = (type: AccountType): string =>
  `That post-quantum address is already in this wallet as ${ACCOUNT_TYPE_NAME[type] ?? 'another account'}, so its key can't be restored there. Nothing was changed.`;
// Restoring a post-quantum key: any other failure, worded from what the wallet
// holds at the address when it is read again after the failure.
/** A write whose outcome is unknown, or a state no read could settle. */
export const POST_QUANTUM_REPAIR_UNCONFIRMED_COPY =
  "Couldn't confirm what the restore changed in this wallet. Close and reopen the app, then check this account.";
/**
 * One post-quantum record there, its slot holding something: which key, or
 * whether this restore wrote it, is not known.
 */
export const POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY =
  "The key slot for that post-quantum address is no longer empty, but the restore couldn't check what it holds. Unlock the app if it's locked, then check this account.";
/** One watch account there. */
export const POST_QUANTUM_REPAIR_WATCH_KEPT_COPY =
  "The watch account at that address is in this wallet, and the post-quantum key wasn't added. Try again.";
/** Nothing there, after replacing a watch account started. */
export const POST_QUANTUM_REPAIR_WATCH_REMOVED_COPY =
  "The watch account at that address was removed, but the post-quantum key wasn't added. Tap Restore post-quantum key again.";
/** Nothing there otherwise, or one post-quantum record with an empty slot. */
export const POST_QUANTUM_REPAIR_NOT_ADDED_COPY =
  "The post-quantum key wasn't added. Try again.";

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
 * Limits shown when choosing a post-quantum account: one line per refusal
 * path above (swap, signer mode, claim, rekey), dApp support, and the fee
 * floor. The surcharge is added to the network's own fee, so the total is at
 * least, not exactly, the multiple of the minimum.
 */
export const POST_QUANTUM_LIMITS_COPY: readonly string[] = [
  "Swaps aren't available.",
  "Many dApps don't support it yet, and the wallet adds the post-quantum fee to a dApp's transactions.",
  "Signer (airgap) mode isn't available.",
  "Claims aren't available.",
  "It can't be rekeyed to another account.",
  `Each transaction costs at least ${FALCON_FEE_MULTIPLIER.toString()}x the network minimum fee.`,
  POST_QUANTUM_PHRASE_RESTORE_COPY,
];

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

// --- dApps (WalletConnect) ---

/** The one-time warning before a post-quantum account works with a dApp. */
export const POST_QUANTUM_DAPP_WARNING_TITLE =
  'Post-quantum accounts with dApps';
export const POST_QUANTUM_DAPP_WARNING_BODY = `Post-quantum accounts are new, and many dApps don't support them yet. A dApp request may fail, or cost more than the dApp shows: a post-quantum signature costs ${String(FALCON_FEE_MULTIPLIER)}x the network minimum fee, so the wallet adds the extra fee to a dApp's transaction when it can. If a dApp doesn't work with this account, ask its team to add post-quantum support, or connect a standard account.`;

/** Under an account that signs with a post-quantum key on `names`. */
export const postQuantumProposalNote = (names: readonly string[]): string =>
  `Signs with a post-quantum key on ${names.join(', ')}. Many dApps don't support these yet.`;

/** A dApp fee the wallet added the post-quantum fee to. */
export const POST_QUANTUM_FEE_ADJUSTED_LABEL = 'Adjusted';
export const POST_QUANTUM_FEE_ADJUSTED_TITLE =
  'Fees raised for post-quantum signing';
export const POST_QUANTUM_FEE_ADJUSTED_COPY =
  "The wallet added the post-quantum fee to the fee the dApp set, because a post-quantum signature costs more and the wallet can't tell whether the dApp already allowed for it. This also changes the group ID of the transactions in that group. The dApp receives the adjusted transactions. If it rejects them, it may not support post-quantum accounts.";
export const postQuantumRequestedFeeCopy = (fee: string): string =>
  `Requested by the dApp: ${fee}`;

const BLOCKED_REASON_COPY: Record<PostQuantumFeeBlockReason, string> = {
  'other-signer': ', because another signer signs part of the same group.',
  'incomplete-group':
    ", because the request doesn't hold the whole transaction group.",
  'fee-overflow': ', because the fee it needs is too large.',
  unreadable: ", because the wallet can't read part of the request.",
};

/** A dApp fee below the post-quantum floor that the wallet can't raise. */
export const postQuantumFeeBlockedCopy = (
  reason: PostQuantumFeeBlockReason
): string =>
  "This request can't be signed with a post-quantum account. Its fee is below what a post-quantum signature needs, and the wallet can't raise it" +
  BLOCKED_REASON_COPY[reason] +
  ' The dApp may not support post-quantum accounts. Reject this request, or use a standard account with this dApp.';

/** A wallet-built group whose Falcon fee is below the floor at review. */
export const WALLET_BUILT_FEE_TOO_LOW_COPY =
  "This transaction's fee is too low for a post-quantum signature. Go back and try again.";
export const WALLET_BUILT_GROUP_EXPIRED_TITLE = 'Review expired';
export const WALLET_BUILT_GROUP_EXPIRED_COPY =
  'This review has expired, so nothing was signed. Go back and review it again.';

/**
 * A wallet-built group with a post-quantum signer whose registration was
 * used by an earlier attempt, released or expired: the review must be built
 * again. Refused before any key is read.
 */
export class WalletBuiltGroupExpiredError extends Error {
  constructor() {
    super(WALLET_BUILT_GROUP_EXPIRED_COPY);
    this.name = 'WalletBuiltGroupExpiredError';
  }
}
export const POST_QUANTUM_FEE_CHANGED_COPY =
  'The network fee changed after you reviewed this request, so nothing was signed. Try again in the dApp.';
export const POST_QUANTUM_DAPP_FEE_TOO_LOW_COPY =
  "This dApp's fee is too low for a post-quantum signature, so nothing was signed. The dApp may not support post-quantum accounts.";
export const POST_QUANTUM_FEE_QUOTE_FAILED_COPY =
  "Couldn't read the network fee for the post-quantum signature.";
export const POST_QUANTUM_FEE_ALERT_TITLE = 'Post-quantum fee';
/** A post-quantum signer that can't sign on this request's network now. */
export const POST_QUANTUM_SIGNER_UNAVAILABLE_COPY =
  "this account's post-quantum signer can't sign here right now";

/**
 * The bytes reviewed for a dApp request aren't the bytes the signer's own
 * fee plan gives at sign time (the network fee changed, or the request did).
 * Refused before any key is read.
 */
export class PostQuantumFeeChangedError extends Error {
  constructor() {
    super(POST_QUANTUM_FEE_CHANGED_COPY);
    this.name = 'PostQuantumFeeChangedError';
  }
}

export const POST_QUANTUM_SIGNER_CHANGED_COPY =
  'How this account signs changed after you reviewed this request, so nothing was signed. Try again in the dApp.';

/**
 * A sender of a dApp request signs with a Falcon key at sign time but didn't
 * on the review, or did on the review and doesn't now. Refused before any
 * fee quote or key read.
 */
export class PostQuantumSignerChangedError extends Error {
  constructor() {
    super(POST_QUANTUM_SIGNER_CHANGED_COPY);
    this.name = 'PostQuantumSignerChangedError';
  }
}

/**
 * A dApp request whose post-quantum fee the wallet can't pay (the plan is
 * blocked). Refused before any key is read.
 */
export class PostQuantumDappFeeError extends Error {
  readonly reason: PostQuantumFeeBlockReason;

  constructor(reason: PostQuantumFeeBlockReason) {
    super(POST_QUANTUM_DAPP_FEE_TOO_LOW_COPY);
    this.name = 'PostQuantumDappFeeError';
    this.reason = reason;
  }
}

/** The alert for a post-quantum fee refusal at sign time; null for any other error. */
export function postQuantumFeeAlert(
  error: unknown
): { title: string; message: string } | null {
  const title = POST_QUANTUM_FEE_ALERT_TITLE;
  if (
    error instanceof FalconFeeTooLowError ||
    error instanceof PostQuantumDappFeeError
  ) {
    return { title, message: POST_QUANTUM_DAPP_FEE_TOO_LOW_COPY };
  }
  if (error instanceof PostQuantumFeeChangedError) {
    return { title, message: POST_QUANTUM_FEE_CHANGED_COPY };
  }
  if (error instanceof PostQuantumSignerChangedError) {
    return { title, message: POST_QUANTUM_SIGNER_CHANGED_COPY };
  }
  if (error instanceof FalconSigningCheckError) {
    return { title, message: error.message };
  }
  return null;
}

/** True only for a post-quantum record (a positive check). */
export function isPostQuantumRecord(
  account: { type?: AccountType | string } | null | undefined
): boolean {
  return account?.type === AccountType.FALCON;
}
