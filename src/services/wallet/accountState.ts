import { NETWORK_REGISTRY } from '@/services/network/config';
/**
 * Whether an address has any on-chain state, read from algod on a given
 * network regardless of the active one. Used by the phrase restore (which
 * account a phrase controls) and the post-quantum salt scan.
 */
import type { NetworkService } from '@/services/network';
import { NetworkId } from '@/types/network';
import { isAccountNotFoundError } from '@/utils/errorMapping';

/** The networks a phrase restore and the salt scan look at. */
export type ChainNetwork = NetworkId;

export const CHAIN_NETWORKS: readonly ChainNetwork[] = NETWORK_REGISTRY.filter(
  (cfg) => cfg.scanOnRestore
).map((cfg) => cfg.id);

/** The algod account fields that decide "has state". */
export interface AccountStateFacts {
  amount: number | bigint;
  totalAssetsOptedIn: number | bigint;
  totalAppsOptedIn: number | bigint;
  totalCreatedAssets: number | bigint;
  totalCreatedApps: number | bigint;
  /** Set when the account is rekeyed. */
  authAddr?: string;
}

export const EMPTY_ACCOUNT_STATE: AccountStateFacts = {
  amount: 0n,
  totalAssetsOptedIn: 0,
  totalAppsOptedIn: 0,
  totalCreatedAssets: 0,
  totalCreatedApps: 0,
};

const nonzero = (value: number | bigint | undefined): boolean =>
  typeof value === 'bigint' ? value !== 0n : Boolean(value);

/**
 * An address has state when it holds any amount, holds or created any asset
 * or app, is rekeyed, or (when `rekeyedToCount` is given) is the auth address
 * of another account.
 */
export function hasAccountState(
  facts: AccountStateFacts,
  rekeyedToCount = 0
): boolean {
  return (
    nonzero(facts.amount) ||
    nonzero(facts.totalAssetsOptedIn) ||
    nonzero(facts.totalAppsOptedIn) ||
    nonzero(facts.totalCreatedAssets) ||
    nonzero(facts.totalCreatedApps) ||
    Boolean(facts.authAddr) ||
    rekeyedToCount > 0
  );
}

/**
 * Reads `address` on `networkId` (algod, `exclude=all`). An account algod does
 * not know reads as empty; any other failure throws, so a caller can tell
 * "nothing there" from "couldn't check".
 */
export async function readAccountState(
  address: string,
  networkId: NetworkId
): Promise<AccountStateFacts> {
  let info: Awaited<ReturnType<NetworkService['getAccountStateSummary']>>;
  try {
    // Loaded on the first read: the network module builds its default
    // instance at import, which the backup restore path (it starts the salt
    // scan) must not do just by importing this.
    const { NetworkService: Network } = await import('@/services/network');
    info = await Network.getInstance(networkId).getAccountStateSummary(address);
  } catch (error) {
    if (isAccountNotFoundError(error)) return EMPTY_ACCOUNT_STATE;
    throw error;
  }
  return {
    amount: info.amount,
    totalAssetsOptedIn: info.totalAssetsOptedIn,
    totalAppsOptedIn: info.totalAppsOptedIn,
    totalCreatedAssets: info.totalCreatedAssets,
    totalCreatedApps: info.totalCreatedApps,
    authAddr: info.authAddr ? info.authAddr.toString() : undefined,
  };
}
