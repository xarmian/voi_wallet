/**
 * Groups the wallet built itself, with fees it fixed for each signer.
 *
 * A builder registers the exact unsigned bytes of a group it built and
 * checked, on its network. The review screen and the signer honour the
 * signing route's `walletBuiltFees` flag only for bytes registered here: a
 * Falcon (post-quantum) sender may then sign the group as built, with no fee
 * plan on top. The registry lives in this process's memory only; nothing
 * outside the app (a link, a dApp request, navigation state) can add to it.
 * A registration is consumed by the signer's first use, expires after
 * WALLET_BUILT_GROUP_TTL_MS, and is cleared by a wipe.
 */
import algosdk from 'algosdk';
import { sha256 } from '@noble/hashes/sha256';
import { registerWipeReset } from '@/services/wipe/gate';
import { falconMinimumFee, type FeeQuote } from './pqFees';

export const WALLET_BUILT_GROUP_TTL_MS = 15 * 60 * 1000;

/** Registered digests, with when each expires. */
const registered = new Map<string, number>();

/**
 * The digest of a group on a network: sha256 over the network id and each
 * transaction's bytes, every part length-prefixed, so neither a changed byte
 * nor a moved boundary between transactions gives the same digest.
 */
function keyOf(transactions: readonly string[], networkId: string): string {
  const parts: Uint8Array[] = [new TextEncoder().encode(networkId)];
  for (const txn of transactions) parts.push(algosdk.base64ToBytes(txn));
  const length = parts.reduce((n, part) => n + 4 + part.length, 0);
  const preimage = new Uint8Array(length);
  const view = new DataView(preimage.buffer);
  let at = 0;
  for (const part of parts) {
    view.setUint32(at, part.length);
    preimage.set(part, at + 4);
    at += 4 + part.length;
  }
  return algosdk.bytesToHex(sha256(preimage));
}

function liveKey(
  transactions: readonly string[],
  networkId: string,
  now: number
): string | null {
  let key: string;
  try {
    key = keyOf(transactions, networkId);
  } catch {
    return null;
  }
  const expires = registered.get(key);
  if (expires === undefined) return null;
  if (now >= expires) {
    registered.delete(key);
    return null;
  }
  return key;
}

/** Register a group this wallet built, as base64 unsigned transactions. */
export function registerWalletBuiltGroup(
  transactions: readonly string[],
  networkId: string,
  now: number = Date.now()
): void {
  for (const [key, expires] of registered)
    if (now >= expires) registered.delete(key);
  registered.set(
    keyOf(transactions, networkId),
    now + WALLET_BUILT_GROUP_TTL_MS
  );
}

/** True while `transactions` on `networkId` are registered (not consumed). */
export function isWalletBuiltGroup(
  transactions: readonly string[],
  networkId: string | undefined,
  now: number = Date.now()
): boolean {
  if (!networkId || transactions.length === 0) return false;
  return liveKey(transactions, networkId, now) !== null;
}

/** Take the registration once: true only for the first use of live bytes. */
export function consumeWalletBuiltGroup(
  transactions: readonly string[],
  networkId: string | undefined,
  now: number = Date.now()
): boolean {
  if (!networkId || transactions.length === 0) return false;
  const key = liveKey(transactions, networkId, now);
  if (key === null) return false;
  registered.delete(key);
  return true;
}

/** Drop a registration the flow no longer needs. */
export function releaseWalletBuiltGroup(
  transactions: readonly string[],
  networkId: string
): void {
  try {
    registered.delete(keyOf(transactions, networkId));
  } catch {
    // Unreadable bytes were never registered.
  }
}

export function clearWalletBuiltGroups(): void {
  registered.clear();
}

registerWipeReset('wallet-built-groups', clearWalletBuiltGroups);

/**
 * The Falcon slots whose fee is below falconMinimumFee under `quote`. An
 * unreadable Falcon slot counts as below.
 */
export function falconSlotsBelowFloor(
  transactions: readonly (algosdk.Transaction | undefined)[],
  falcon: readonly boolean[],
  quote: FeeQuote
): number[] {
  const low: number[] = [];
  falcon.forEach((isFalcon, index) => {
    if (!isFalcon) return;
    const txn = transactions[index];
    if (!txn || txn.fee < falconMinimumFee(txn, quote)) low.push(index);
  });
  return low;
}
