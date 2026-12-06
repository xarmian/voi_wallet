import { networkWithCapability } from '@/services/network/config';
import { useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { subscribeWithSelector } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AccountMetadata,
  AccountType,
  StandardAccountMetadata,
  WatchAccountMetadata,
  RekeyedAccountMetadata,
  LedgerAccountMetadata,
  RemoteSignerAccountMetadata,
  FalconAccountMetadata,
  Wallet,
  WalletSettings,
  CreateAccountRequest,
  ImportFalconAccountRequest,
  ImportAccountRequest,
  AddWatchAccountRequest,
  DetectRekeyedAccountRequest,
  ImportRemoteSignerAccountRequest,
  AccountDeletionExpectation,
  AccountBalance,
  AssetParams,
  TransactionInfo,
} from '../types/wallet';
import { MultiAccountWalletService } from '../services/wallet';
import { NetworkService } from '../services/network';
import { NetworkId } from '../types/network';
import { getEnvoi, EnvoiNameInfo } from '../services/envoi';
import { MimirApiService, Arc200TokenMetadata } from '../services/mimir';
import tokenMappingService from '../services/token-mapping';
import { isExcludedMappingToken } from '../services/token-mapping/excludedTokens';
import { MultiNetworkBalanceService } from '../services/network/multi-network';
import {
  TokenMapping,
  MultiNetworkBalance,
} from '../services/token-mapping/types';
import { dedupeTransactions } from '@/utils/transactions';
import {
  AssetSortBy,
  AssetSortOrder,
  AssetFilterStorage,
  DEFAULT_ASSET_FILTER_SETTINGS,
} from '@/utils/assetFilterStorage';
import {
  notificationService,
  DEFAULT_NOTIFICATION_PREFERENCES,
} from '@/services/notifications';
import { invalidateAccountSubscribePasses } from '@/services/notifications/subscribePass';
import { realtimeService } from '@/services/realtime';
import { redactError } from '@/utils/logRedaction';
import { withTimeout } from '@/utils/withTimeout';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import {
  deriveRekeyState,
  RekeyState,
  subscribeRekeySigner,
} from '@/services/wallet/rekeyState';
import { probeOwnKey } from '@/services/wallet/ownKeyCustody';
import { recordRekeyObservation } from './rekeyDisplayStatus';
import { getRekeyStatusEpoch } from '@/services/wallet/rekeyStatusInvalidation';

/**
 * A transaction-load failure, tagged with the resource it belongs to:
 * `'all'` for the account-wide history, or `${assetId}_asa|arc200` for a
 * single asset's history (the same key used by `assetTransactionsPagination`).
 */
export interface TransactionsError {
  scope: string;
  message: string;
}

/** Account-wide transaction history, as opposed to a single asset's. */
export const ALL_TRANSACTIONS_SCOPE = 'all';

export const assetTransactionsScope = (
  assetId: number,
  isArc200: boolean
): string => `${assetId}_${isArc200 ? 'arc200' : 'asa'}`;

/**
 * Monotonic per-account request counter for transaction loads.
 *
 * `recentTransactions` is a single array shared by the account-wide and
 * per-asset loaders, so two loads of DIFFERENT scopes can be in flight at once
 * (they must be — deduping them away means a screen never fetches at all).
 * Whichever response landed last used to win, which could leave the newest
 * requested view showing another scope's result. Every load takes a token and
 * applies its result only while that token is still the newest, so a stale
 * response can never overwrite a fresher one.
 *
 * This mirrors the generation counter already used for network health probes
 * in `services/network`.
 */
const transactionsRequestSeq = new Map<string, number>();

const nextTransactionsRequest = (accountId: string): number => {
  const next = (transactionsRequestSeq.get(accountId) ?? 0) + 1;
  transactionsRequestSeq.set(accountId, next);
  return next;
};

const isLatestTransactionsRequest = (
  accountId: string,
  token: number
): boolean => transactionsRequestSeq.get(accountId) === token;

/** Move every per-account request token on, so no in-flight load can commit. */
const supersedeAll = (seq: Map<string, number>) => {
  for (const [accountId, token] of seq) seq.set(accountId, token + 1);
};

/**
 * Same generation guard as `transactionsRequestSeq`, for the aggregate
 * multi-network balance. Retry and pull-to-refresh both force a load, so two
 * can overlap; without this an older failure landing after a newer success
 * would replace fresh balances with a stale error banner.
 */
const multiNetworkRequestSeq = new Map<string, number>();

const nextMultiNetworkRequest = (accountId: string): number => {
  const next = (multiNetworkRequestSeq.get(accountId) ?? 0) + 1;
  multiNetworkRequestSeq.set(accountId, next);
  return next;
};

const isLatestMultiNetworkRequest = (
  accountId: string,
  token: number
): boolean => multiNetworkRequestSeq.get(accountId) === token;

/**
 * Commit guard for single-network balance fetches (TASK-59 / R-05).
 *
 * A balance fetch takes seconds, and the network can switch underneath it:
 * NetworkService mutates its shared instance in place, so a request issued on
 * network A can resolve after the wallet is on B (or on A again, after A→B→A)
 * and land A's balances in B's UI and persisted cache. Each fetch therefore
 * takes a token — the network it was issued on, the balance epoch, and a
 * per-account request id — and commits only while all three are still current:
 * - `networkId`: the active network has not changed since issue;
 * - `epoch`: no network switch happened in between (catches A→B→A, where the
 *   network id alone matches again). `invalidateBalanceRequests` bumps it;
 * - `requestId`: no newer fetch for the same account was issued since, so an
 *   older response (e.g. a slow batch refresh) can't overwrite a fresher one.
 */
interface BalanceRequestToken {
  networkId: NetworkId;
  epoch: number;
  requestId: number;
}

let balanceEpoch = 0;
const balanceRequestSeq = new Map<string, number>();

const beginBalanceRequest = (
  accountId: string,
  networkId: NetworkId
): BalanceRequestToken => {
  const requestId = (balanceRequestSeq.get(accountId) ?? 0) + 1;
  balanceRequestSeq.set(accountId, requestId);
  return { networkId, epoch: balanceEpoch, requestId };
};

/** Still the newest balance request for this account (ignores network). */
const isLatestBalanceRequest = (
  accountId: string,
  token: BalanceRequestToken
): boolean => balanceRequestSeq.get(accountId) === token.requestId;

const isCurrentBalanceRequest = (
  accountId: string,
  token: BalanceRequestToken
): boolean =>
  token.epoch === balanceEpoch &&
  isLatestBalanceRequest(accountId, token) &&
  NetworkService.getInstance().getCurrentNetworkId() === token.networkId;

/**
 * A persisted-cache hydration that read `networkId` at `epoch` may still be
 * applied: no switch has started (epoch) or published (network) since. The
 * switch clears in-memory balances when it publishes, so a hydration whose
 * storage read lands after that must not write the old network's balances back.
 */
const isHydrationCurrent = (networkId: NetworkId, epoch: number): boolean =>
  epoch === balanceEpoch &&
  NetworkService.getInstance().getCurrentNetworkId() === networkId;

/**
 * Invalidate one account's in-flight balance fetches (e.g. on deletion, so a
 * late commit can't recreate the deleted account's accountStates entry).
 */
const invalidateAccountBalanceRequests = (accountId: string): void => {
  balanceRequestSeq.set(accountId, (balanceRequestSeq.get(accountId) ?? 0) + 1);
};

/**
 * Invalidate every in-flight single-network balance fetch so none of them can
 * commit. Called by the network store BEFORE it switches networks.
 */
export const invalidateBalanceRequests = (): void => {
  balanceEpoch += 1;
};

const toTransactionsError = (
  error: unknown,
  scope: string,
  fallback: string
): TransactionsError => ({
  scope,
  message: error instanceof Error ? error.message : fallback,
});

// Account-specific state for UI
interface AccountUIState {
  isLoading: boolean;
  /**
   * Most recent failure for this account, whatever the operation. Kept as the
   * coarse "something went wrong here" signal.
   */
  lastError: string | null;
  /**
   * Operation-scoped failures (TASK-40 / U-03). `lastError` alone cannot drive
   * a per-surface error state: every loader clears it on start, so a balance
   * refresh would erase a transaction-load failure and the transaction list
   * would silently fall back to its "No Transactions" empty state — exactly the
   * indistinguishable-from-empty defect being fixed. Each surface therefore
   * reads its own field.
   */
  balanceError: string | null;
  /**
   * Scoped so an asset-history failure is not rendered as an account-history
   * failure (and vice versa) — both loaders write into the SAME
   * `recentTransactions` array, so an unscoped field leaks across screens.
   */
  transactionsError: TransactionsError | null;
  multiNetworkBalanceError: string | null;
  balance?: AccountBalance;
  /** Network that produced balance; committed and cleared with it. */
  balanceNetworkId?: NetworkId;
  recentTransactions: TransactionInfo[];
  /**
   * Which resource `recentTransactions` currently holds — `'all'` or an asset
   * scope. The account-wide and per-asset loaders share ONE array, so without
   * this tag AssetDetailScreen renders the account-wide history as the asset's
   * own (and a failed asset fetch looks like a partial success). Consumers read
   * the array only when the tag matches what they are showing.
   */
  recentTransactionsScope: string | null;
  isBalanceLoading: boolean;
  isBackgroundRefreshing: boolean;
  balanceLastUpdated: number;
  isTransactionsLoading: boolean;
  /**
   * Which resource the in-flight transaction load is fetching. The skip guard
   * dedupes IDENTICAL requests; skipping a request for a DIFFERENT resource
   * would silently never fetch it, leaving that screen showing another scope's
   * (filtered-out) rows as an empty list forever.
   */
  transactionsLoadScope: string | null;
  envoiName?: EnvoiNameInfo | null;
  isEnvoiLoading: boolean;
  // Pagination state for transactions
  transactionsPagination?: {
    nextToken?: string;
    hasMore: boolean;
    isLoadingMore: boolean;
  };
  // Pagination state for asset-specific transactions
  assetTransactionsPagination?: Record<
    string,
    {
      nextToken?: string;
      hasMore: boolean;
      isLoadingMore: boolean;
    }
  >;
  // Multi-network balance state
  multiNetworkBalance?: MultiNetworkBalance;
  isMultiNetworkBalanceLoading: boolean;
  multiNetworkBalanceLastUpdated: number;
}

// Main wallet store state
interface WalletState {
  // Core wallet data
  wallet: Wallet | null;
  isInitialized: boolean;
  isLoading: boolean;
  lastError: string | null;
  /**
   * TASK-514: the last load could not tell whether a wallet exists (a storage
   * read failed, or the wallet blob is unreadable). Distinct from a load that
   * succeeded and found no wallet. With no active account Home shows "We
   * couldn't load your accounts" with Try again when this is set, and Get
   * Started only when it is not. With an active account on screen (the store
   * keeps the wallet it had) Home shows WalletLoadFailedBanner instead; it never
   * offers Get Started.
   */
  walletLoadFailed: boolean;
  /**
   * TASK-514: how many loads have failed in this session. Each failed load adds
   * one, so a notice the user dismissed can tell a NEW failure from the one they
   * already saw. A successful load clears walletLoadFailed but not the count.
   */
  walletLoadFailures: number;

  // Account-specific UI states
  accountStates: Record<string, AccountUIState>;

  // Token metadata cache
  tokenMetadataCache: Record<number, Arc200TokenMetadata>;
  pendingTokenRequests: Set<number>;

  // ASA params cache keyed by `${networkId}:${assetId}` — asset IDs are per
  // network, so the same numeric ID can be a different asset on Voi vs Algorand.
  assetMetadataCache: Record<string, AssetParams>;
  pendingAssetRequests: Set<string>;

  // Multi-network view mode
  viewMode: 'single-network' | 'multi-network';
  assetNetworkFilter: 'all' | 'voi' | 'algorand';
  tokenMappings: TokenMapping[];
  isTokenMappingsLoading: boolean;

  // Asset filter and sort settings
  assetSortBy: AssetSortBy;
  assetSortOrder: AssetSortOrder;
  assetFilterBalanceThreshold: number | null;
  assetFilterValueThreshold: number | null;
  assetNativeTokensFirst: boolean;

  // UI state
  isAccountSelectorVisible: boolean;
  isAddAccountModalVisible: boolean;
  selectedAccountType: AccountType | null;

  // Actions
  initialize: () => Promise<void>;
  refresh: () => Promise<void>;

  // Account management actions
  createAccount: (
    request: CreateAccountRequest
  ) => Promise<StandardAccountMetadata>;
  importAccount: (
    request: ImportAccountRequest
  ) => Promise<StandardAccountMetadata>;
  /**
   * Import a post-quantum account from its phrase. Resolves the record and
   * its Falcon public key (for the restore's salt scan).
   */
  importFalconAccount: (request: ImportFalconAccountRequest) => Promise<{
    account: FalconAccountMetadata;
    publicKey: Uint8Array;
    /** The record was already here; its key was put back. */
    repaired?: true;
  }>;
  addWatchAccount: (
    request: AddWatchAccountRequest
  ) => Promise<WatchAccountMetadata>;
  detectRekeyedAccount: (
    request: DetectRekeyedAccountRequest
  ) => Promise<RekeyedAccountMetadata>;
  addRemoteSignerAccount: (
    request: ImportRemoteSignerAccountRequest
  ) => Promise<RemoteSignerAccountMetadata>;
  deleteAccount: (
    accountId: string,
    expected: AccountDeletionExpectation
  ) => Promise<void>;

  // Account operations
  setActiveAccount: (accountId: string) => Promise<void>;
  updateAccountLabel: (accountId: string, label: string) => Promise<void>;
  /**
   * TASK-45 — persist that the user completed the recovery-phrase verification
   * quiz for `accountId`. Persist-then-set (no optimistic update): the Home
   * warning banner must never disappear before the flag is durably written.
   */
  markBackupVerified: (
    accountId: string,
    expectedAddress: string
  ) => Promise<void>;
  updateAccountColor: (accountId: string, color: string) => Promise<void>;
  toggleAccountVisibility: (accountId: string) => Promise<void>;

  // Balance and transaction management
  loadAccountBalance: (
    accountId: string,
    forceRefresh?: boolean
  ) => Promise<void>;
  loadAccountTransactions: (accountId: string) => Promise<void>;
  loadAssetTransactions: (
    accountId: string,
    assetId: number,
    isArc200?: boolean
  ) => Promise<void>;
  loadMoreAssetTransactions: (
    accountId: string,
    assetId: number,
    isArc200?: boolean
  ) => Promise<void>;
  loadAllTransactions: (accountId: string) => Promise<void>;
  loadMoreTransactions: (accountId: string) => Promise<void>;
  refreshAllBalances: () => Promise<void>;

  // Envoi name management
  loadEnvoiName: (accountId: string) => Promise<void>;
  loadEnvoiNamesBatch: (accountIds: string[]) => Promise<void>;
  refreshAllEnvoiNames: () => Promise<void>;

  // Token metadata cache management
  loadTokenMetadata: (contractIds: number[]) => Promise<void>;
  getTokenMetadata: (contractId: number) => Arc200TokenMetadata | null;

  // ASA params cache management
  loadAssetMetadata: (assetIds: number[]) => Promise<void>;
  getAssetMetadata: (assetId: number) => AssetParams | null;

  // Multi-network view mode management
  setViewMode: (mode: 'single-network' | 'multi-network') => Promise<void>;
  toggleViewMode: () => Promise<void>;
  setAssetNetworkFilter: (filter: 'all' | 'voi' | 'algorand') => Promise<void>;
  loadMultiNetworkBalance: (
    accountId: string,
    forceRefresh?: boolean
  ) => Promise<void>;
  loadTokenMappings: (forceRefresh?: boolean) => Promise<void>;
  refreshTokenMappings: () => Promise<void>;

  // Asset filter and sort management
  setAssetSortBy: (sortBy: AssetSortBy) => Promise<void>;
  setAssetSortOrder: (sortOrder: AssetSortOrder) => Promise<void>;
  setAssetFilterBalanceThreshold: (threshold: number | null) => Promise<void>;
  setAssetFilterValueThreshold: (threshold: number | null) => Promise<void>;
  setAssetNativeTokensFirst: (nativeFirst: boolean) => Promise<void>;
  loadAssetFilterSettings: () => Promise<void>;
  resetAssetFilterSettings: () => Promise<void>;

  // Cache management
  clearSingleNetworkCache: (accountId?: string) => Promise<void>;
  clearMultiNetworkCache: (accountId?: string) => Promise<void>;
  clearAllBalanceCache: () => Promise<void>;

  // Wallet settings
  updateWalletSettings: (settings: Partial<WalletSettings>) => Promise<void>;

  // UI state actions
  showAccountSelector: () => void;
  hideAccountSelector: () => void;
  showAddAccountModal: (accountType?: AccountType) => void;
  hideAddAccountModal: () => void;

  // Error handling
  clearError: () => void;
  clearAccountError: (accountId: string) => void;
}

const createInitialAccountState = (): AccountUIState => ({
  isLoading: false,
  lastError: null,
  balanceError: null,
  transactionsError: null,
  multiNetworkBalanceError: null,
  recentTransactions: [],
  recentTransactionsScope: null,
  isBalanceLoading: false,
  isBackgroundRefreshing: false,
  balanceLastUpdated: 0,
  isTransactionsLoading: false,
  transactionsLoadScope: null,
  envoiName: null,
  isEnvoiLoading: false,
  transactionsPagination: {
    hasMore: true,
    isLoadingMore: false,
  },
  multiNetworkBalance: undefined,
  isMultiNetworkBalanceLoading: false,
  multiNetworkBalanceLastUpdated: 0,
});

// Helper functions for persistent balance cache
const BALANCE_CACHE_KEY = '@voi_wallet_balance_cache_v2'; // v2: Network-aware caching
const MULTI_NETWORK_BALANCE_CACHE_KEY =
  '@voi_wallet_multi_network_balance_cache';

interface PersistedBalanceData {
  balance: AccountBalance;
  lastUpdated: number;
  networkId: NetworkId; // Track which network this balance is from
}

interface PersistedMultiNetworkBalanceData {
  balance: MultiNetworkBalance;
  lastUpdated: number;
}

// Generate cache key for single-network balance
const getSingleNetworkCacheKey = (
  accountId: string,
  networkId: NetworkId
): string => {
  return `${accountId}_single_${networkId}`;
};

// Generate cache key for multi-network balance
const getMultiNetworkCacheKey = (accountId: string): string => {
  return `${accountId}_multi`;
};

const persistBalanceCache = async (
  balanceCache: Record<string, PersistedBalanceData>
) => {
  try {
    // Custom JSON serialization that handles BigInt values
    const serializedData = JSON.stringify(balanceCache, (key, value) => {
      if (typeof value === 'bigint') {
        return { __bigint: value.toString() };
      }
      return value;
    });
    await AsyncStorage.setItem(BALANCE_CACHE_KEY, serializedData);
  } catch (error) {
    console.warn('Failed to persist balance cache:', error);
  }
};

const loadPersistedBalanceCache = async (): Promise<
  Record<string, PersistedBalanceData>
> => {
  try {
    const cached = await AsyncStorage.getItem(BALANCE_CACHE_KEY);
    if (cached) {
      // Custom JSON deserialization that handles BigInt values
      return JSON.parse(cached, (key, value) => {
        if (value && typeof value === 'object' && value.__bigint) {
          return BigInt(value.__bigint);
        }
        // Read caches written before nativePrice replaced the per-chain fields.
        if (
          value &&
          typeof value === 'object' &&
          ('voiPrice' in value || 'algoPrice' in value)
        ) {
          const { voiPrice, algoPrice, ...balance } = value;
          return {
            ...balance,
            nativePrice: balance.nativePrice ?? voiPrice ?? algoPrice,
          };
        }
        return value;
      });
    }
  } catch (error) {
    console.warn('Failed to load persisted balance cache:', error);
  }
  return {};
};

// Persists are read-modify-write of ONE AsyncStorage blob, so concurrent ones
// (a batch refresh persists every account at once) would drop each other's
// entries. Chain them so each reads the previous one's write (TASK-59).
//
// EVERY writer or remover of BALANCE_CACHE_KEY goes through this chain — the
// cache clears included — so a clear can never be overtaken by a deferred write
// that had already started its setItem (the clear would silently not stick).
let balancePersistQueue: Promise<void> = Promise.resolve();

/**
 * Run one balance-cache storage operation after every earlier one settles.
 * The caller sees the operation's own outcome; the chain itself never rejects,
 * so a failed operation can't wedge later ones.
 */
const enqueueBalanceCacheOp = (op: () => Promise<void>): Promise<void> => {
  const run = balancePersistQueue.then(op);
  balancePersistQueue = run.catch(() => {});
  return run;
};

/**
 * Remove the persisted balance caches from outside the store (backup restore,
 * TASK-398). Invalidates every in-flight single-network fetch first, then runs
 * the removal on the balance-cache chain: a deferred persist already queued
 * re-checks its token at its turn and skips, so it can't re-add an entry after
 * the removal. BALANCE_CACHE_KEY is always removed, even when the caller's
 * enumeration ran before a first persist created it. The invalidated fetches
 * can no longer settle their own loading flags, so they are cleared here.
 * Rejects with the storage error so the caller can fail.
 */
export const removePersistedBalanceCaches = (
  extraKeys: string[] = []
): Promise<void> => {
  invalidateBalanceRequests();
  useWalletStore.setState((state) => {
    const accountStates: Record<string, AccountUIState> = {};
    for (const [id, current] of Object.entries(state.accountStates)) {
      accountStates[id] =
        current.isBalanceLoading || current.isBackgroundRefreshing
          ? {
              ...current,
              isBalanceLoading: false,
              isBackgroundRefreshing: false,
            }
          : current;
    }
    return { accountStates };
  });
  const keys = [...new Set([BALANCE_CACHE_KEY, ...extraKeys])];
  return enqueueBalanceCacheOp(() => AsyncStorage.multiRemove(keys));
};

const persistBalanceToStorage = (
  accountId: string,
  balance: AccountBalance,
  lastUpdated: number,
  networkId: NetworkId,
  // Re-checked right before the write: a network switch can clear the cache
  // after the result was committed to state but before this deferred persist
  // runs, and a stale balance must not be written back (TASK-59).
  isStillCurrent: () => boolean
): Promise<void> => {
  // writeBalanceToStorage catches its own errors, so this never rejects.
  return enqueueBalanceCacheOp(() =>
    writeBalanceToStorage(
      accountId,
      balance,
      lastUpdated,
      networkId,
      isStillCurrent
    )
  );
};

const writeBalanceToStorage = async (
  accountId: string,
  balance: AccountBalance,
  lastUpdated: number,
  networkId: NetworkId,
  isStillCurrent: () => boolean
) => {
  try {
    if (!isStillCurrent()) return;
    const cacheKey = getSingleNetworkCacheKey(accountId, networkId);

    // Load existing cache
    const existingCache = await loadPersistedBalanceCache();
    // No await between this check and the write below.
    if (!isStillCurrent()) return;

    // Update with new balance data (using network-specific key)
    const updatedCache = {
      ...existingCache,
      [cacheKey]: {
        balance,
        lastUpdated,
        networkId,
      },
    };

    // Persist the updated cache
    await persistBalanceCache(updatedCache);
  } catch (error) {
    console.warn('Failed to persist balance for account:', accountId, error);
  }
};

// Multi-network balance cache functions
const persistMultiNetworkBalanceCache = async (
  balanceCache: Record<string, PersistedMultiNetworkBalanceData>
) => {
  try {
    const serializedData = JSON.stringify(balanceCache, (key, value) => {
      if (typeof value === 'bigint') {
        return { __bigint: value.toString() };
      }
      return value;
    });
    await AsyncStorage.setItem(MULTI_NETWORK_BALANCE_CACHE_KEY, serializedData);
  } catch (error) {
    console.warn('Failed to persist multi-network balance cache:', error);
  }
};

const loadPersistedMultiNetworkBalanceCache = async (): Promise<
  Record<string, PersistedMultiNetworkBalanceData>
> => {
  try {
    const cached = await AsyncStorage.getItem(MULTI_NETWORK_BALANCE_CACHE_KEY);
    if (cached) {
      const parsed: Record<string, PersistedMultiNetworkBalanceData> =
        JSON.parse(cached, (key, value) => {
          if (value && typeof value === 'object' && value.__bigint) {
            return BigInt(value.__bigint);
          }
          return value;
        });
      // An entry built while an excluded token was still mapped carries it
      // inside a merged asset: drop the entry so the next fetch rebuilds it.
      return Object.fromEntries(
        Object.entries(parsed).filter(
          ([, entry]) =>
            !entry?.balance?.assets?.some(
              (asset) =>
                asset.isMapped &&
                asset.sourceBalances?.some((source) =>
                  isExcludedMappingToken(
                    source.networkId,
                    source.balance?.assetId
                  )
                )
            )
        )
      );
    }
  } catch (error) {
    console.warn(
      'Failed to load persisted multi-network balance cache:',
      error
    );
  }
  return {};
};

const persistMultiNetworkBalanceToStorage = async (
  accountId: string,
  balance: MultiNetworkBalance,
  lastUpdated: number,
  // The wipe epoch when the balance was fetched: a wipe since then must not
  // see the previous wallet's balance written back (TASK-492).
  epoch: number
) => {
  try {
    const cacheKey = getMultiNetworkCacheKey(accountId);

    // Load existing cache
    const existingCache = await loadPersistedMultiNetworkBalanceCache();
    // No await between this check and the write below.
    if (wipedSince(epoch)) return;

    // Update with new balance data
    const updatedCache = {
      ...existingCache,
      [cacheKey]: {
        balance,
        lastUpdated,
      },
    };

    // Persist the updated cache
    await persistMultiNetworkBalanceCache(updatedCache);
  } catch (error) {
    console.warn(
      'Failed to persist multi-network balance for account:',
      accountId,
      error
    );
  }
};

// Coalescer for the wallet-store initialize(): a single shared in-flight promise
// so duplicate/concurrent initialize() calls (e.g. HomeScreen's mount effect
// firing a second time when the remote-signer store finishes initializing) dedupe
// into one init pass instead of rebuilding accountStates and refetching balances
// twice on cold start. It is reset on settle, so a later explicit
// initialize()/refresh()/account-switch still re-runs initialization normally.
let walletInitializationPromise: Promise<void> | null = null;

/** Bound on the strict wallet probe a load runs when it finds no wallet. */
const WALLET_PROBE_TIMEOUT_MS = 5000;

// In-flight balance-load dedup. Keyed by `${accountId}:${networkId}` (NOT
// accountId alone): loadAccountBalance captures the network before its await and
// persists a network-scoped cache, so a network switch mid-load must NOT let a
// caller on the new network join (and receive/persist) the previous network's
// result. Concurrent callers for the same account+network (HomeScreen mount,
// pull-to-refresh, SendScreen, the transactionSuccess force-refresh) share one
// promise, so the expensive fetch chain runs exactly once (balance loads no
// longer persist rekey metadata, TASK-425 U5). Module-level (not a store field) so it survives initialize()'s
// accountStates reset. Entries are always removed in a `finally`, so a failed
// load can never wedge future loads.
const balanceLoadsInFlight = new Map<string, Promise<void>>();
// TASK-458 (Codex passes C #2, D #1): an explicit (forced) refresh joins an
// in-flight load only while that load's authority read is not yet issued (it
// will then be issued after the press, so TASK-49's mount + pull-to-refresh
// dedup holds). Once the read is out it may predate an external rekey, so the
// caller joins a queued follow-up whose read is not yet issued, or queues one.
const balanceReadsIssued = new Set<string>();
const forcedBalanceFollowUps = new Map<string, Promise<void>>();

export const useWalletStore = create<WalletState>()(
  subscribeWithSelector((set, get) => ({
    // Initial state
    wallet: null,
    isInitialized: false,
    isLoading: false,
    lastError: null,
    walletLoadFailed: false,
    walletLoadFailures: 0,
    accountStates: {},
    tokenMetadataCache: {},
    pendingTokenRequests: new Set(),
    assetMetadataCache: {},
    pendingAssetRequests: new Set(),
    viewMode: 'multi-network', // Default to multi-network view
    assetNetworkFilter: 'all', // Default to showing all networks
    tokenMappings: [],
    isTokenMappingsLoading: false,
    assetSortBy: DEFAULT_ASSET_FILTER_SETTINGS.sortBy,
    assetSortOrder: DEFAULT_ASSET_FILTER_SETTINGS.sortOrder,
    assetFilterBalanceThreshold: DEFAULT_ASSET_FILTER_SETTINGS.balanceThreshold,
    assetFilterValueThreshold: DEFAULT_ASSET_FILTER_SETTINGS.valueThreshold,
    assetNativeTokensFirst: DEFAULT_ASSET_FILTER_SETTINGS.nativeTokensFirst,
    isAccountSelectorVisible: false,
    isAddAccountModalVisible: false,
    selectedAccountType: null,

    // All getters removed to prevent infinite loops

    // Initialization
    initialize: async () => {
      // If an initialize() is already in flight, share it instead of starting a
      // second full init pass (this dedupes the double mount-effect fire). The
      // promise is cleared in the finally below, so later explicit
      // initialize()/refresh()/account-switch calls still re-initialize.
      if (walletInitializationPromise) {
        return walletInitializationPromise;
      }

      let resolveInitialization: () => void = () => {};
      const thisPass = new Promise<void>((resolve) => {
        resolveInitialization = resolve;
      });
      walletInitializationPromise = thisPass;

      // A wipe while this pass reads, or a pass started during a wipe, must
      // not install the previous wallet (TASK-492).
      const epoch = wipeEpoch();
      try {
        set({ isLoading: true, lastError: null });

        // Batch the three mutually-independent cold-boot reads (F-03): the asset
        // network filter, the asset filter settings (which is itself internally a
        // single Promise.all over its keys), and the current wallet. They gated
        // each other only through serial awaits, so they run concurrently here.
        //
        // The filter/settings reads keep their ORIGINAL non-fatal semantics: a
        // failure warns and falls back to defaults WITHOUT aborting wallet load.
        // They are wrapped in `.catch(() => sentinel)` so they never reject the
        // Promise.all. getCurrentWallet() is intentionally NOT wrapped, so its
        // rejection still propagates to the outer catch (lastError), exactly as
        // when it was the third serial await.
        //
        // Balance-cache loads remain STRICTLY AFTER this — they key into the
        // resolved account list and depend on it, so they must not race ahead of
        // getCurrentWallet.
        const [persistedFilter, filterSettings, wallet] = await Promise.all([
          AsyncStorage.getItem('@wallet-asset-network-filter').catch(
            (error) => {
              console.warn(
                'Failed to load persisted asset network filter:',
                error
              );
              return null;
            }
          ),
          AssetFilterStorage.loadAssetFilterSettings().catch((error) => {
            console.warn(
              'Failed to load persisted asset filter settings:',
              error
            );
            return null;
          }),
          MultiAccountWalletService.getCurrentWallet(),
        ]);

        if (
          persistedFilter &&
          ['all', 'voi', 'algorand'].includes(persistedFilter)
        ) {
          set({
            assetNetworkFilter: persistedFilter as 'all' | 'voi' | 'algorand',
          });
        }

        if (filterSettings) {
          set({
            assetSortBy: filterSettings.sortBy,
            assetSortOrder: filterSettings.sortOrder,
            assetFilterBalanceThreshold: filterSettings.balanceThreshold,
            assetFilterValueThreshold: filterSettings.valueThreshold,
            assetNativeTokensFirst: filterSettings.nativeTokensFirst,
          });
        }

        if (wallet) {
          // Initialize account states
          const accountStates: Record<string, AccountUIState> = {};
          wallet.accounts.forEach((account) => {
            accountStates[account.id] = createInitialAccountState();
          });

          const currentViewMode = get().viewMode;
          const networkService = NetworkService.getInstance();
          const currentNetwork = networkService.getCurrentNetworkId();

          if (currentViewMode === 'multi-network') {
            // Load multi-network cached balances
            const persistedMultiCache =
              await loadPersistedMultiNetworkBalanceCache();

            wallet.accounts.forEach((account) => {
              const cacheKey = getMultiNetworkCacheKey(account.id);
              const persistedData = persistedMultiCache[cacheKey];

              if (persistedData && persistedData.balance) {
                accountStates[account.id] = {
                  ...accountStates[account.id],
                  multiNetworkBalance: persistedData.balance,
                  multiNetworkBalanceLastUpdated: persistedData.lastUpdated,
                };
              }
            });
          } else {
            // Load single-network cached balances
            const hydrationEpoch = balanceEpoch;
            const persistedCache = await loadPersistedBalanceCache();
            const hydrate = isHydrationCurrent(currentNetwork, hydrationEpoch);

            wallet.accounts.forEach((account) => {
              const cacheKey = getSingleNetworkCacheKey(
                account.id,
                currentNetwork
              );
              const persistedData = persistedCache[cacheKey];

              // Verify the cached data is for the current network
              if (
                hydrate &&
                persistedData &&
                persistedData.balance &&
                persistedData.networkId === currentNetwork
              ) {
                accountStates[account.id] = {
                  ...accountStates[account.id],
                  balance: persistedData.balance,
                  balanceNetworkId: persistedData.networkId,
                  balanceLastUpdated: persistedData.lastUpdated,
                };
              }
            });
          }

          if (wipedSince(epoch)) return;
          set({
            wallet,
            accountStates,
            isInitialized: true,
            walletLoadFailed: false,
          });
        } else {
          // getCurrentWallet() swallows storage read errors and resolves null, so
          // null alone does not mean "no wallet" (TASK-514). Only a STRICT read
          // that succeeds and finds no accounts is a genuine empty wallet; a
          // read that fails, or that finds accounts the first read missed, is a
          // failed load, and Home must not tell the user to get started.
          //
          // Bounded (TASK-469): refresh() waits on this pass, so a probe that
          // never settles would hang every awaited refresh. A timeout is a
          // failed load.
          let loadFailed: boolean;
          try {
            loadFailed = await withTimeout(
              MultiAccountWalletService.hasWalletWithAccountsStrict(),
              WALLET_PROBE_TIMEOUT_MS,
              () => new Error('wallet probe timed out')
            );
          } catch {
            loadFailed = true;
          }
          if (wipedSince(epoch)) return;
          set({
            isInitialized: true,
            walletLoadFailed: loadFailed,
            ...(loadFailed
              ? { walletLoadFailures: get().walletLoadFailures + 1 }
              : {}),
          });
        }
      } catch (error) {
        if (wipedSince(epoch)) return;
        set({
          lastError:
            error instanceof Error
              ? error.message
              : 'Failed to initialize wallet',
          isInitialized: true,
          // An exception during a load is not "no wallet" either.
          walletLoadFailed: true,
          walletLoadFailures: get().walletLoadFailures + 1,
        });
      } finally {
        // A wipe dropped this pass: a newer one may own the store now.
        if (walletInitializationPromise === thisPass) {
          set({ isLoading: false });
          walletInitializationPromise = null;
        }
        resolveInitialization();
      }
    },

    refresh: async () => {
      // Explicit refreshes (pull-to-refresh, post-import/switch, error recovery)
      // must reflect the latest persisted state, so they must never coalesce onto
      // an init that is already in flight and may predate the caller's storage
      // mutation. Wait for any in-flight pass to settle (the coalescer clears the
      // promise in its finally), then run a guaranteed-fresh initialize().
      if (walletInitializationPromise) {
        await walletInitializationPromise;
      }
      await get().initialize();
    },

    // Account management
    createAccount: async (request: CreateAccountRequest) => {
      try {
        set({ isLoading: true, lastError: null });

        const newAccount =
          await MultiAccountWalletService.createStandardAccount(request);

        // createStandardAccount already persisted the wallet metadata (via
        // addAccountToWallet, which creates the wallet on the first account).
        // TASK-220: re-read the authoritative wallet instead of issuing a second,
        // now generation-guarded, createWallet write — that redundant write both
        // double-persisted and would need its own creation-generation handling.
        const wallet = await MultiAccountWalletService.getCurrentWallet();

        // Initialize account state
        const { accountStates } = get();
        accountStates[newAccount.id] = createInitialAccountState();

        set({
          wallet,
          accountStates: { ...accountStates },
        });

        // Auto-subscribe new account to notifications if service is initialized
        if (notificationService.getDeviceId()) {
          notificationService
            .subscribeAccount(
              newAccount.address,
              DEFAULT_NOTIFICATION_PREFERENCES
            )
            .catch((err) =>
              console.warn(
                'Failed to subscribe new account to notifications:',
                err
              )
            );
          realtimeService.addAddress(newAccount.address);
        }

        return newAccount;
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to create account';
        set({ lastError: errorMessage });
        throw error;
      } finally {
        set({ isLoading: false });
      }
    },

    importFalconAccount: async (request: ImportFalconAccountRequest) => {
      try {
        set({ isLoading: true, lastError: null });

        const imported =
          await MultiAccountWalletService.importFalconAccountFromMnemonic(
            request
          );
        const wallet = await MultiAccountWalletService.getCurrentWallet();

        if (imported.repaired) {
          // The record and its state were already here: keep the state.
          set({ wallet });
        } else {
          const { accountStates } = get();
          accountStates[imported.account.id] = createInitialAccountState();

          set({
            wallet,
            accountStates: { ...accountStates },
          });
        }

        // No messaging key derives from a post-quantum account. A record whose
        // key was put back keeps the subscription it had: subscribing again
        // would reset the preferences chosen for it to the defaults.
        if (!imported.repaired && notificationService.getDeviceId()) {
          notificationService
            .subscribeAccount(imported.account.address, {
              ...DEFAULT_NOTIFICATION_PREFERENCES,
              messages: false,
            })
            .catch((err) =>
              console.warn(
                'Failed to subscribe imported account to notifications:',
                redactError(err)
              )
            );
          realtimeService.addAddress(imported.account.address);
        }

        return imported;
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to import account';
        set({ lastError: errorMessage });
        throw error;
      } finally {
        set({ isLoading: false });
      }
    },

    importAccount: async (request: ImportAccountRequest) => {
      try {
        set({ isLoading: true, lastError: null });

        const importedAccount =
          await MultiAccountWalletService.importStandardAccount(request);
        const wallet = await MultiAccountWalletService.getCurrentWallet();

        // Initialize account state
        const { accountStates } = get();
        accountStates[importedAccount.id] = createInitialAccountState();

        set({
          wallet,
          accountStates: { ...accountStates },
        });

        // Auto-subscribe imported account to notifications if service is initialized
        if (notificationService.getDeviceId()) {
          notificationService
            .subscribeAccount(
              importedAccount.address,
              DEFAULT_NOTIFICATION_PREFERENCES
            )
            .catch((err) =>
              console.warn(
                'Failed to subscribe imported account to notifications:',
                err
              )
            );
          realtimeService.addAddress(importedAccount.address);
        }

        return importedAccount;
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to import account';
        set({ lastError: errorMessage });
        throw error;
      } finally {
        set({ isLoading: false });
      }
    },

    addWatchAccount: async (request: AddWatchAccountRequest) => {
      try {
        set({ isLoading: true, lastError: null });

        const watchAccount =
          await MultiAccountWalletService.addWatchAccount(request);
        const wallet = await MultiAccountWalletService.getCurrentWallet();

        // Initialize account state
        const { accountStates } = get();
        accountStates[watchAccount.id] = createInitialAccountState();

        set({
          wallet,
          accountStates: { ...accountStates },
        });

        // Auto-subscribe watch account to notifications (with messages disabled)
        if (notificationService.getDeviceId()) {
          notificationService
            .subscribeAccount(watchAccount.address, {
              ...DEFAULT_NOTIFICATION_PREFERENCES,
              messages: false, // Watch accounts can't decrypt messages
            })
            .catch((err) =>
              console.warn(
                'Failed to subscribe watch account to notifications:',
                err
              )
            );
          realtimeService.addAddress(watchAccount.address);
        }

        return watchAccount;
      } catch (error) {
        const errorMessage =
          error instanceof Error
            ? error.message
            : 'Failed to add watch account';
        set({ lastError: errorMessage });
        throw error;
      } finally {
        set({ isLoading: false });
      }
    },

    detectRekeyedAccount: async (request: DetectRekeyedAccountRequest) => {
      try {
        set({ isLoading: true, lastError: null });

        const rekeyedAccount =
          await MultiAccountWalletService.detectRekeyedAccount(request);
        const wallet = await MultiAccountWalletService.getCurrentWallet();

        // Initialize account state
        const { accountStates } = get();
        accountStates[rekeyedAccount.id] = createInitialAccountState();

        set({
          wallet,
          accountStates: { ...accountStates },
        });

        // Auto-subscribe rekeyed account to notifications if service is initialized
        if (notificationService.getDeviceId()) {
          notificationService
            .subscribeAccount(
              rekeyedAccount.address,
              DEFAULT_NOTIFICATION_PREFERENCES
            )
            .catch((err) =>
              console.warn(
                'Failed to subscribe rekeyed account to notifications:',
                err
              )
            );
          realtimeService.addAddress(rekeyedAccount.address);
        }

        return rekeyedAccount;
      } catch (error) {
        const errorMessage =
          error instanceof Error
            ? error.message
            : 'Failed to detect rekeyed account';
        set({ lastError: errorMessage });
        throw error;
      } finally {
        set({ isLoading: false });
      }
    },

    addRemoteSignerAccount: async (
      request: ImportRemoteSignerAccountRequest
    ) => {
      try {
        set({ isLoading: true, lastError: null });

        const remoteSignerAccount =
          await MultiAccountWalletService.addRemoteSignerAccount(request);
        const wallet = await MultiAccountWalletService.getCurrentWallet();

        // Initialize account state
        const { accountStates } = get();
        accountStates[remoteSignerAccount.id] = createInitialAccountState();

        set({
          wallet,
          accountStates: { ...accountStates },
        });

        // Auto-subscribe remote signer account to notifications (with messages disabled)
        if (notificationService.getDeviceId()) {
          notificationService
            .subscribeAccount(remoteSignerAccount.address, {
              ...DEFAULT_NOTIFICATION_PREFERENCES,
              messages: false, // Remote signer accounts can't decrypt messages locally
            })
            .catch((err) =>
              console.warn(
                'Failed to subscribe remote signer account to notifications:',
                err
              )
            );
          realtimeService.addAddress(remoteSignerAccount.address);
        }

        return remoteSignerAccount;
      } catch (error) {
        const errorMessage =
          error instanceof Error
            ? error.message
            : 'Failed to add remote signer account';
        set({ lastError: errorMessage });
        throw error;
      } finally {
        set({ isLoading: false });
      }
    },

    deleteAccount: async (
      accountId: string,
      expected: AccountDeletionExpectation
    ) => {
      try {
        set({ isLoading: true, lastError: null });

        // Cancel any in-flight deferred subscribe pass BEFORE the deletion
        // starts. That pass holds a wallet snapshot taken at app start and
        // finishes with one batched write; if it landed after this deletion it
        // would re-create a subscription for the account being removed — in a
        // session that never unmounted, so the teardown path never fires.
        // MultiAccountWalletService.deleteAccount invalidates too (it is the
        // chokepoint for callers that bypass this store); doing it here as well
        // closes the window a few awaits earlier. (TASK-192.)
        invalidateAccountSubscribePasses();

        // Get the account address before deletion for unsubscribing
        const { wallet: currentWallet } = get();
        const accountToDelete = currentWallet?.accounts.find(
          (a) => a.id === accountId
        );
        const addressToUnsubscribe = accountToDelete?.address;

        // The service checks post-quantum keys under their lock before deletion.
        await MultiAccountWalletService.deleteAccount(accountId, expected);
        const wallet = await MultiAccountWalletService.getCurrentWallet();

        // Remove account state. Invalidate its in-flight balance fetches in the
        // same synchronous step, so none can commit afterwards and recreate the
        // entry; and remove it functionally (the old code `delete`d from the
        // live state object, mutating it in place) (TASK-59).
        invalidateAccountBalanceRequests(accountId);
        set((state) => {
          const nextAccountStates = { ...state.accountStates };
          delete nextAccountStates[accountId];
          return { wallet, accountStates: nextAccountStates };
        });

        // Unsubscribe deleted account from notifications
        if (addressToUnsubscribe && notificationService.getDeviceId()) {
          notificationService
            .unsubscribeAccount(addressToUnsubscribe)
            .catch((err) =>
              console.warn(
                'Failed to unsubscribe deleted account from notifications:',
                err
              )
            );
          realtimeService.removeAddress(addressToUnsubscribe);
        }
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to delete account';
        set({ lastError: errorMessage });
        throw error;
      } finally {
        set({ isLoading: false });
      }
    },

    // Account operations
    setActiveAccount: async (accountId: string) => {
      try {
        await MultiAccountWalletService.setActiveAccount(accountId);
        const wallet = await MultiAccountWalletService.getCurrentWallet();
        set({ wallet });
      } catch (error) {
        const errorMessage =
          error instanceof Error
            ? error.message
            : 'Failed to set active account';
        set({ lastError: errorMessage });
        throw error;
      }
    },

    markBackupVerified: async (accountId: string, expectedAddress: string) => {
      // Persist FIRST. If the write fails the banner stays up, which is the safe
      // direction — better a redundant prompt than a silently-cleared warning on
      // an account whose phrase was never confirmed.
      const persistedAccount =
        await MultiAccountWalletService.markBackupVerified(
          accountId,
          expectedAddress
        );

      set((state) => {
        if (!state.wallet) {
          return {};
        }
        return {
          wallet: {
            ...state.wallet,
            // Merge ONLY the backup fields, and only onto the same identity:
            // replacing the whole record could regress a conversion or rekey
            // update that reached the store while the write was queued.
            accounts: state.wallet.accounts.map((account) =>
              account.id === persistedAccount.id &&
              account.address === persistedAccount.address &&
              (account.type === AccountType.STANDARD ||
                account.type === AccountType.REKEYED ||
                account.type === AccountType.FALCON)
                ? {
                    ...account,
                    backupVerified: persistedAccount.backupVerified,
                    backupCreatedAt: persistedAccount.backupCreatedAt,
                  }
                : account
            ),
          },
        };
      });
    },

    updateAccountLabel: async (accountId: string, label: string) => {
      const { wallet } = get();
      if (!wallet) {
        return;
      }

      const normalizedLabel = label.trim();
      const sanitizedLabel =
        normalizedLabel.length > 0 ? normalizedLabel : undefined;

      const previousWalletSnapshot = {
        ...wallet,
        accounts: wallet.accounts.map((account) => ({ ...account })),
      };

      // Optimistically update local state for immediate feedback
      const optimisticallyUpdatedAccounts = wallet.accounts.map((account) =>
        account.id === accountId
          ? { ...account, label: sanitizedLabel }
          : account
      );

      set({
        wallet: { ...wallet, accounts: optimisticallyUpdatedAccounts },
      });

      try {
        const persistedAccount =
          await MultiAccountWalletService.updateAccountLabel(accountId, label);

        set((state) => {
          if (!state.wallet) {
            return {};
          }

          const accounts = state.wallet.accounts.map((account) =>
            account.id === persistedAccount.id ? persistedAccount : account
          );

          return {
            wallet: {
              ...state.wallet,
              accounts,
            },
          };
        });
      } catch (error) {
        set({ wallet: previousWalletSnapshot });
        throw error;
      }
    },

    updateAccountColor: async (accountId: string, color: string) => {
      try {
        const { wallet } = get();
        if (!wallet) return;

        // Update local state immediately for better UX
        const updatedAccounts = wallet.accounts.map((acc) =>
          acc.id === accountId ? { ...acc, color } : acc
        );

        set({
          wallet: { ...wallet, accounts: updatedAccounts },
        });

        // TODO: Implement server-side color update
        // await MultiAccountWalletService.updateAccountColor(accountId, color);
      } catch (error) {
        // Revert on error
        await get().refresh();
        throw error;
      }
    },

    toggleAccountVisibility: async (accountId: string) => {
      try {
        const { wallet } = get();
        if (!wallet) return;

        // Update local state immediately for better UX
        const updatedAccounts = wallet.accounts.map((acc) =>
          acc.id === accountId ? { ...acc, isHidden: !acc.isHidden } : acc
        );

        set({
          wallet: { ...wallet, accounts: updatedAccounts },
        });

        // TODO: Implement server-side visibility update
        // await MultiAccountWalletService.updateAccountVisibility(accountId, !account.isHidden);
      } catch (error) {
        // Revert on error
        await get().refresh();
        throw error;
      }
    },

    // Balance and transaction management
    loadAccountBalance: async (accountId: string, forceRefresh = false) => {
      // TASK-492: none starts during a wipe (the account is the previous wallet's).
      if (wipedSince(wipeEpoch())) return;
      // TASK-458: a load begun before a wipe/reset never writes display status.
      const rekeyEpoch = getRekeyStatusEpoch();
      const { accountStates } = get();
      const accountState =
        accountStates[accountId] || createInitialAccountState();

      // Define cache expiry time (30 seconds for background refresh logic)
      const CACHE_EXPIRY_MS = 30 * 1000;
      const now = Date.now();
      const isCacheExpired =
        now - accountState.balanceLastUpdated > CACHE_EXPIRY_MS;
      const hasExistingBalance = !!accountState.balance;

      // If we have cached data and not forcing refresh, check if we need background update
      if (!forceRefresh && hasExistingBalance) {
        // If cache is fresh, don't refresh at all
        if (!isCacheExpired) {
          return;
        }
        // If cache is stale, do background refresh (don't show loading state)
        // This allows cached data to stay visible while refreshing
      }

      // Key the in-flight entry by the network at call time so a caller that
      // arrives after a network switch gets a different key and starts its own
      // load instead of joining — and inheriting — the previous network's request.
      // (The network the balance is actually fetched/persisted on is re-read
      // inside the load below, right before the fetch, so persistence always
      // matches the fetched network exactly as it did before this change.)
      const networkService = NetworkService.getInstance();
      const keyNetworkId = networkService.getCurrentNetworkId();
      // The epoch is part of the key too: after A→B→A a caller must not join a
      // load issued before the switches, whose result the commit guard drops.
      // TASK-458 (Codex pass E #2): the reset epoch is part of the key too, so a
      // caller after a wipe/reset never joins a load fenced off from publishing.
      const inFlightKey = `${accountId}:${keyNetworkId}:${balanceEpoch}:${rekeyEpoch}`;

      // In-flight dedup: concurrent callers (HomeScreen mount, pull-to-refresh,
      // SendScreen, the transactionSuccess force-refresh) for the same
      // account+network share this one promise, so the expensive fetch chain
      // runs exactly once and every caller sees the same result. forceRefresh
      // joins an active load rather than launching a duplicate; when nothing is
      // in flight it still starts a fresh load (the
      // cache-freshness early-return above already honored forceRefresh's
      // "ignore fresh cache" semantics).
      const existingLoad = balanceLoadsInFlight.get(inFlightKey);
      if (existingLoad) {
        if (!forceRefresh || !balanceReadsIssued.has(inFlightKey))
          return existingLoad;
        const queued = forcedBalanceFollowUps.get(inFlightKey);
        if (queued) return queued;
        // Let the earlier load finish (its commit is still valid), then run
        // one whose read is issued after this press. Dequeued as it starts,
        // so a later press queues its own.
        const followUp = existingLoad
          .catch(() => {})
          .then(() => {
            forcedBalanceFollowUps.delete(inFlightKey);
            // Codex pass E #1: requested before a wipe/reset that has since
            // happened, so it doesn't run with the new epoch.
            if (getRekeyStatusEpoch() !== rekeyEpoch) return;
            return get().loadAccountBalance(accountId, true);
          });
        forcedBalanceFollowUps.set(inFlightKey, followUp);
        return followUp;
      }

      // TASK-59: issued on the key network; commits below only while current.
      const requestToken = beginBalanceRequest(accountId, keyNetworkId);
      const currentNetworkId = requestToken.networkId;

      // A stale result is dropped. If this was still the account's newest
      // request (only the network moved on), nothing else will clear the
      // loading flags it raised, so clear them here.
      const settleStaleRequest = () => {
        if (!isLatestBalanceRequest(accountId, requestToken)) return;
        set((state) => {
          const current = state.accountStates[accountId];
          if (
            !current ||
            (!current.isBalanceLoading && !current.isBackgroundRefreshing)
          ) {
            return state;
          }
          return {
            accountStates: {
              ...state.accountStates,
              [accountId]: {
                ...current,
                isBalanceLoading: false,
                isBackgroundRefreshing: false,
              },
            },
          };
        });
      };

      // Functional per-account write: merges into the LATEST state, so an
      // interleaved update (another account's load, a network-switch cache
      // clear) is never overwritten by a snapshot taken before an await.
      const patchAccountState = (patch: Partial<AccountUIState>) => {
        set((state) => ({
          accountStates: {
            ...state.accountStates,
            [accountId]: {
              ...(state.accountStates[accountId] ?? accountState),
              ...patch,
            },
          },
        }));
      };

      const loadPromise = (async () => {
        try {
          // Resolve account fresh from service (repairs missing addresses if needed)
          const account = await MultiAccountWalletService.getAccount(accountId);

          if (!isCurrentBalanceRequest(accountId, requestToken)) {
            settleStaleRequest();
            return;
          }

          // Determine loading state based on cache availability
          const shouldShowLoading = !hasExistingBalance || forceRefresh;
          const shouldShowBackgroundRefresh =
            hasExistingBalance && !forceRefresh;

          patchAccountState({
            isBalanceLoading: shouldShowLoading,
            isBackgroundRefreshing: shouldShowBackgroundRefresh,
            lastError: null,
            balanceError: null,
          });

          balanceReadsIssued.add(inFlightKey);
          const balance = await networkService.getAccountBalance(
            account.address
          );

          // A fetch that straddled a network switch (or was superseded by a
          // newer fetch for this account) must not land: drop it before the
          // state write and the cache persist.
          if (!isCurrentBalanceRequest(accountId, requestToken)) {
            settleStaleRequest();
            return;
          }

          // Rekey state is derived per network; balance loads never change
          // persisted account kind or legacy rekey metadata.
          patchAccountState({
            balance,
            balanceNetworkId: currentNetworkId,
            isBalanceLoading: false,
            isBackgroundRefreshing: false,
            balanceLastUpdated: now,
          });
          // TASK-458: display-only, so an external rekey shows after a refresh.
          if (getRekeyStatusEpoch() === rekeyEpoch)
            recordRekeyObservation(
              account.address,
              currentNetworkId,
              balance.rekeyInfo
            );

          // Persist the updated balance cache with network ID
          setTimeout(() => {
            void persistBalanceToStorage(
              accountId,
              balance,
              now,
              currentNetworkId,
              () => isCurrentBalanceRequest(accountId, requestToken)
            );
          }, 0);
        } catch (error) {
          // A failed balance load used to be completely silent: it wrote
          // balanceError into state, but nothing logged and — outside HomeScreen,
          // which renders that error — nothing displayed it either. The account
          // just stayed balance-less. SwapScreen's one-shot load effect is keyed
          // on `!singleNetworkBalance`, which never changes after a failure, so
          // it could not even retry. Diagnosing that took device instrumentation
          // for want of one line.
          console.error(
            `Failed to load balance for account ${accountId}:`,
            redactError(error)
          );
          // A stale request's failure is as irrelevant as its success: don't
          // paint an error banner over the network/request that replaced it.
          if (!isCurrentBalanceRequest(accountId, requestToken)) {
            settleStaleRequest();
            return;
          }
          const message =
            error instanceof Error ? error.message : 'Failed to load balance';
          patchAccountState({
            lastError: message,
            balanceError: message,
            isBalanceLoading: false,
            isBackgroundRefreshing: false,
          });
        }
      })();

      // Register before the first await inside the promise has a chance to settle
      // so overlapping callers observe and join it, and always clear it in
      // `finally` — even on throw — so a failed load can never wedge future loads.
      balanceLoadsInFlight.set(inFlightKey, loadPromise);
      try {
        await loadPromise;
      } finally {
        balanceLoadsInFlight.delete(inFlightKey);
        balanceReadsIssued.delete(inFlightKey);
      }
    },

    loadAccountTransactions: async (accountId: string) => {
      // TASK-492: none starts during a wipe (the account is the previous wallet's).
      if (wipedSince(wipeEpoch())) return;
      // 0 = not yet issued, so a failure before the request was taken out
      // (e.g. account resolution) still reports against the current view.
      let requestToken = 0;
      try {
        const { accountStates } = get();
        const accountState =
          accountStates[accountId] || createInitialAccountState();

        console.log(`Loading transactions for account: ${accountId}`);

        // Skip only a duplicate of the SAME scope — see transactionsLoadScope.
        if (
          accountState.isTransactionsLoading &&
          accountState.transactionsLoadScope === ALL_TRANSACTIONS_SCOPE
        ) {
          console.log(
            `Transactions already loading for account: ${accountId}, skipping`
          );
          return;
        }

        requestToken = nextTransactionsRequest(accountId);

        // Resolve account fresh from service (repairs missing addresses if needed)
        const account = await MultiAccountWalletService.getAccount(accountId);

        // Freshness must be re-checked BEFORE any write: a newer scope may have
        // completed during the await above, and re-raising the loading flag from
        // this stale snapshot would strand the UI in a spinner (this request's
        // own response is dropped by the guard further down).
        if (!isLatestTransactionsRequest(accountId, requestToken)) return;
        const currentState = get().accountStates[accountId] ?? accountState;

        set({
          accountStates: {
            ...get().accountStates,
            [accountId]: {
              ...currentState,
              isTransactionsLoading: true,
              transactionsLoadScope: ALL_TRANSACTIONS_SCOPE,
              lastError: null,
              transactionsError: null,
            },
          },
        });

        const networkService = NetworkService.getInstance();
        const transactions = await networkService.getTransactionHistory(
          account.address
        );
        const dedupedTransactions = dedupeTransactions(transactions);

        if (!isLatestTransactionsRequest(accountId, requestToken)) return;

        set({
          accountStates: {
            ...get().accountStates,
            [accountId]: {
              ...get().accountStates[accountId],
              recentTransactions: dedupedTransactions,
              recentTransactionsScope: ALL_TRANSACTIONS_SCOPE,
              isTransactionsLoading: false,
            },
          },
        });
      } catch (error) {
        // A superseded request must not blame the view that replaced it.
        if (
          requestToken &&
          !isLatestTransactionsRequest(accountId, requestToken)
        ) {
          return;
        }
        const { accountStates } = get();
        set({
          accountStates: {
            ...accountStates,
            [accountId]: {
              ...accountStates[accountId],
              lastError:
                error instanceof Error
                  ? error.message
                  : 'Failed to load transactions',
              transactionsError: toTransactionsError(
                error,
                ALL_TRANSACTIONS_SCOPE,
                'Failed to load transactions'
              ),
              isTransactionsLoading: false,
            },
          },
        });
      }
    },

    loadAssetTransactions: async (
      accountId: string,
      assetId: number,
      isArc200: boolean = false
    ) => {
      // TASK-492: none starts during a wipe (the account is the previous wallet's).
      if (wipedSince(wipeEpoch())) return;
      // 0 = not yet issued, so a failure before the request was taken out
      // (e.g. account resolution) still reports against the current view.
      let requestToken = 0;
      try {
        const { accountStates } = get();
        const accountState =
          accountStates[accountId] || createInitialAccountState();

        console.log(
          `Loading asset transactions for account: ${accountId}, assetId: ${assetId}, isArc200: ${isArc200}`
        );

        // Skip only a duplicate of the SAME scope — see transactionsLoadScope.
        if (
          accountState.isTransactionsLoading &&
          accountState.transactionsLoadScope ===
            assetTransactionsScope(assetId, isArc200)
        ) {
          console.log(
            `Transactions already loading for account: ${accountId}, skipping`
          );
          return;
        }

        requestToken = nextTransactionsRequest(accountId);

        // Resolve account fresh from service
        const account = await MultiAccountWalletService.getAccount(accountId);

        // Freshness must be re-checked BEFORE any write: a newer scope may have
        // completed during the await above, and re-raising the loading flag from
        // this stale snapshot would strand the UI in a spinner (this request's
        // own response is dropped by the guard further down).
        if (!isLatestTransactionsRequest(accountId, requestToken)) return;
        const currentState = get().accountStates[accountId] ?? accountState;

        set({
          accountStates: {
            ...get().accountStates,
            [accountId]: {
              ...currentState,
              isTransactionsLoading: true,
              transactionsLoadScope: assetTransactionsScope(assetId, isArc200),
              lastError: null,
              transactionsError: null,
            },
          },
        });

        const networkService = NetworkService.getInstance();
        const limit = 30; // Initial page size
        const result = await networkService.getAssetTransactionHistory(
          account.address,
          assetId,
          isArc200,
          limit
        );

        // Create asset key for pagination tracking
        const assetKey = assetTransactionsScope(assetId, isArc200);

        // Deduplicate transactions by ID (in case API returns duplicates)
        const uniqueTransactions = dedupeTransactions(result.transactions);

        if (!isLatestTransactionsRequest(accountId, requestToken)) return;

        set({
          accountStates: {
            ...get().accountStates,
            [accountId]: {
              ...get().accountStates[accountId],
              recentTransactions: uniqueTransactions,
              recentTransactionsScope: assetKey,
              isTransactionsLoading: false,
              assetTransactionsPagination: {
                ...get().accountStates[accountId]?.assetTransactionsPagination,
                [assetKey]: {
                  nextToken: result.nextToken,
                  hasMore: result.hasMore,
                  isLoadingMore: false,
                },
              },
            },
          },
        });
      } catch (error) {
        // A superseded request must not blame the view that replaced it.
        if (
          requestToken &&
          !isLatestTransactionsRequest(accountId, requestToken)
        ) {
          return;
        }
        const { accountStates } = get();
        set({
          accountStates: {
            ...accountStates,
            [accountId]: {
              ...accountStates[accountId],
              lastError:
                error instanceof Error
                  ? error.message
                  : 'Failed to load asset transactions',
              transactionsError: toTransactionsError(
                error,
                assetTransactionsScope(assetId, isArc200),
                'Failed to load asset transactions'
              ),
              isTransactionsLoading: false,
            },
          },
        });
      }
    },

    loadMoreAssetTransactions: async (
      accountId: string,
      assetId: number,
      isArc200: boolean = false
    ) => {
      // TASK-492: none starts during a wipe (the account is the previous wallet's).
      if (wipedSince(wipeEpoch())) return;
      // 0 = not yet issued; see nextTransactionsRequest.
      let requestToken = 0;
      try {
        const { accountStates } = get();
        const accountState =
          accountStates[accountId] || createInitialAccountState();

        const assetKey = assetTransactionsScope(assetId, isArc200);
        const pagination = accountState.assetTransactionsPagination?.[assetKey];

        // Don't load more if already loading or no more data
        if (!pagination?.hasMore || pagination?.isLoadingMore) {
          return;
        }

        // This appends into the shared array, so it takes a request token too:
        // a page that lands after the view has switched scope must be dropped
        // rather than mixed into the new scope's list.
        requestToken = nextTransactionsRequest(accountId);

        // Resolve account fresh from service
        const account = await MultiAccountWalletService.getAccount(accountId);

        if (!isLatestTransactionsRequest(accountId, requestToken)) return;

        // Set loading more state
        set({
          accountStates: {
            ...get().accountStates,
            [accountId]: {
              ...(get().accountStates[accountId] ?? accountState),
              transactionsError: null,
              assetTransactionsPagination: {
                ...accountState.assetTransactionsPagination,
                [assetKey]: {
                  ...pagination,
                  isLoadingMore: true,
                },
              },
            },
          },
        });

        const networkService = NetworkService.getInstance();
        const limit = 30;
        const result = await networkService.getAssetTransactionHistory(
          account.address,
          assetId,
          isArc200,
          limit,
          pagination.nextToken
        );

        // Deduplicate transactions by ID
        const existingIds = new Set(
          accountState.recentTransactions.map((tx) => tx.id)
        );
        const newTransactions = result.transactions.filter(
          (tx) => !existingIds.has(tx.id)
        );

        // Append new transactions to existing ones and deduplicate
        const updatedTransactions = dedupeTransactions([
          ...accountState.recentTransactions,
          ...newTransactions,
        ]);

        if (!isLatestTransactionsRequest(accountId, requestToken)) return;

        set({
          accountStates: {
            ...get().accountStates,
            [accountId]: {
              ...get().accountStates[accountId],
              recentTransactions: updatedTransactions,
              recentTransactionsScope: assetKey,
              assetTransactionsPagination: {
                ...get().accountStates[accountId]?.assetTransactionsPagination,
                [assetKey]: {
                  nextToken: result.nextToken,
                  hasMore: result.hasMore,
                  isLoadingMore: false,
                },
              },
            },
          },
        });
      } catch (error) {
        const { accountStates } = get();
        const assetKey = assetTransactionsScope(assetId, isArc200);
        set({
          accountStates: {
            ...accountStates,
            [accountId]: {
              ...accountStates[accountId],
              // See loadMoreTransactions: a failed page is surfaced as a
              // retryable footer instead of silently ending pagination — but
              // only while this is still the request the view is waiting on.
              ...(isLatestTransactionsRequest(accountId, requestToken)
                ? {
                    transactionsError: toTransactionsError(
                      error,
                      assetKey,
                      'Failed to load more asset transactions'
                    ),
                  }
                : {}),
              assetTransactionsPagination: {
                ...accountStates[accountId]?.assetTransactionsPagination,
                [assetKey]: {
                  ...accountStates[accountId]?.assetTransactionsPagination?.[
                    assetKey
                  ],
                  hasMore:
                    accountStates[accountId]?.assetTransactionsPagination?.[
                      assetKey
                    ]?.hasMore ?? false,
                  isLoadingMore: false,
                },
              },
            },
          },
        });
        console.error(
          'Failed to load more asset transactions:',
          redactError(error)
        );
      }
    },

    loadAllTransactions: async (accountId: string) => {
      // TASK-492: none starts during a wipe (the account is the previous wallet's).
      if (wipedSince(wipeEpoch())) return;
      // 0 = not yet issued, so a failure before the request was taken out
      // (e.g. account resolution) still reports against the current view.
      let requestToken = 0;
      try {
        const { accountStates } = get();
        const accountState =
          accountStates[accountId] || createInitialAccountState();

        console.log(`Loading all transactions for account: ${accountId}`);

        // Skip only a duplicate of the SAME scope — see transactionsLoadScope.
        if (
          accountState.isTransactionsLoading &&
          accountState.transactionsLoadScope === ALL_TRANSACTIONS_SCOPE
        ) {
          console.log(
            `Transactions already loading for account: ${accountId}, skipping`
          );
          return;
        }

        requestToken = nextTransactionsRequest(accountId);

        // Resolve account fresh from service
        const account = await MultiAccountWalletService.getAccount(accountId);

        // Freshness must be re-checked BEFORE any write: a newer scope may have
        // completed during the await above, and re-raising the loading flag from
        // this stale snapshot would strand the UI in a spinner (this request's
        // own response is dropped by the guard further down).
        if (!isLatestTransactionsRequest(accountId, requestToken)) return;
        const currentState = get().accountStates[accountId] ?? accountState;

        set({
          accountStates: {
            ...get().accountStates,
            [accountId]: {
              ...currentState,
              isTransactionsLoading: true,
              transactionsLoadScope: ALL_TRANSACTIONS_SCOPE,
              lastError: null,
              transactionsError: null,
            },
          },
        });

        const networkService = NetworkService.getInstance();
        const result = await networkService.getAllTransactionHistory(
          account.address,
          50
        );

        const uniqueTransactions = dedupeTransactions(result.transactions);

        if (!isLatestTransactionsRequest(accountId, requestToken)) return;

        set({
          accountStates: {
            ...get().accountStates,
            [accountId]: {
              ...get().accountStates[accountId],
              recentTransactions: uniqueTransactions,
              recentTransactionsScope: ALL_TRANSACTIONS_SCOPE,
              isTransactionsLoading: false,
              transactionsPagination: {
                nextToken: result.nextToken,
                hasMore: !!result.nextToken,
                isLoadingMore: false,
              },
            },
          },
        });
      } catch (error) {
        // A superseded request must not blame the view that replaced it.
        if (
          requestToken &&
          !isLatestTransactionsRequest(accountId, requestToken)
        ) {
          return;
        }
        const { accountStates } = get();
        set({
          accountStates: {
            ...accountStates,
            [accountId]: {
              ...accountStates[accountId],
              lastError:
                error instanceof Error
                  ? error.message
                  : 'Failed to load all transactions',
              transactionsError: toTransactionsError(
                error,
                ALL_TRANSACTIONS_SCOPE,
                'Failed to load all transactions'
              ),
              isTransactionsLoading: false,
            },
          },
        });
      }
    },

    loadMoreTransactions: async (accountId: string) => {
      // TASK-492: none starts during a wipe (the account is the previous wallet's).
      if (wipedSince(wipeEpoch())) return;
      // 0 = not yet issued; see nextTransactionsRequest.
      let requestToken = 0;
      try {
        const { accountStates } = get();
        const accountState =
          accountStates[accountId] || createInitialAccountState();

        // Don't load more if already loading or no more data
        if (
          !accountState.transactionsPagination?.hasMore ||
          accountState.transactionsPagination?.isLoadingMore
        ) {
          return;
        }

        // See loadMoreAssetTransactions: appends into the shared array, so a
        // page landing after a scope switch must be dropped.
        requestToken = nextTransactionsRequest(accountId);

        // Resolve account fresh from service
        const account = await MultiAccountWalletService.getAccount(accountId);

        if (!isLatestTransactionsRequest(accountId, requestToken)) return;

        // Set loading more state
        set({
          accountStates: {
            ...get().accountStates,
            [accountId]: {
              ...(get().accountStates[accountId] ?? accountState),
              transactionsError: null,
              transactionsPagination: {
                ...accountState.transactionsPagination,
                isLoadingMore: true,
              },
            },
          },
        });

        const networkService = NetworkService.getInstance();
        const result = await networkService.getAllTransactionHistory(
          account.address,
          50,
          accountState.transactionsPagination?.nextToken
        );

        // Deduplicate transactions by ID
        const existingIds = new Set(
          accountState.recentTransactions.map((tx) => tx.id)
        );
        const newTransactions = result.transactions.filter(
          (tx) => !existingIds.has(tx.id)
        );

        // Append new transactions to existing ones and ensure uniqueness
        const updatedTransactions = dedupeTransactions([
          ...accountState.recentTransactions,
          ...newTransactions,
        ]);

        if (!isLatestTransactionsRequest(accountId, requestToken)) return;

        set({
          accountStates: {
            ...get().accountStates,
            [accountId]: {
              ...get().accountStates[accountId],
              recentTransactions: updatedTransactions,
              recentTransactionsScope: ALL_TRANSACTIONS_SCOPE,
              transactionsPagination: {
                nextToken: result.nextToken,
                hasMore: !!result.nextToken,
                isLoadingMore: false,
              },
            },
          },
        });
      } catch (error) {
        const { accountStates } = get();
        set({
          accountStates: {
            ...accountStates,
            [accountId]: {
              ...accountStates[accountId],
              // Surfaced as a retryable list footer rather than a whole-screen
              // error: the already-loaded page is still valid, only the next
              // page failed. Previously this was console-only, so pagination
              // just silently stopped. Only blame the current view.
              ...(isLatestTransactionsRequest(accountId, requestToken)
                ? {
                    transactionsError: toTransactionsError(
                      error,
                      ALL_TRANSACTIONS_SCOPE,
                      'Failed to load more transactions'
                    ),
                  }
                : {}),
              transactionsPagination: {
                hasMore: true,
                ...accountStates[accountId]?.transactionsPagination,
                isLoadingMore: false,
              },
            },
          },
        });
        console.error('Failed to load more transactions:', redactError(error));
      }
    },

    refreshAllBalances: async () => {
      // TASK-458: a refresh begun before a wipe/reset never writes display status.
      const rekeyEpoch = getRekeyStatusEpoch();
      const { wallet } = get();
      if (!wallet) return;

      const networkService = NetworkService.getInstance();
      const currentNetworkId = networkService.getCurrentNetworkId();
      const now = Date.now();

      // TASK-59: every account's fetch takes a commit token up front. The batch
      // used to snapshot accountStates here and write the whole map back after
      // seconds of fetching, discarding interleaved updates — including the
      // network-switch cache clear, so old-network balances reappeared.
      const tokens = new Map(
        wallet.accounts.map((account) => [
          account.id,
          beginBalanceRequest(account.id, currentNetworkId),
        ])
      );

      // Fetch all balances in parallel without individual state updates
      const balancePromises = wallet.accounts.map(async (account) => {
        try {
          // Resolve account fresh from service
          const freshAccount = await MultiAccountWalletService.getAccount(
            account.id
          );
          const balance = await networkService.getAccountBalance(
            freshAccount.address
          );

          return {
            accountId: account.id,
            account: freshAccount,
            balance,
            error: null,
          };
        } catch (error) {
          return {
            accountId: account.id,
            account,
            balance: null,
            error:
              error instanceof Error ? error.message : 'Failed to load balance',
          };
        }
      });

      const results = await Promise.allSettled(balancePromises);

      // Keep only results whose request is still current; a stale one (network
      // switched, or a newer fetch for that account was issued) is dropped.
      const patches = new Map<string, Partial<AccountUIState>>();

      for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        const { accountId, account, balance, error } = result.value;
        const token = tokens.get(accountId);
        if (!token || !isCurrentBalanceRequest(accountId, token)) continue;

        if (error) {
          patches.set(accountId, {
            lastError: error,
            balanceError: error,
            isBalanceLoading: false,
            isBackgroundRefreshing: false,
          });
        } else if (balance) {
          // TASK-458: display-only, so an external rekey shows after a refresh.
          if (getRekeyStatusEpoch() === rekeyEpoch)
            recordRekeyObservation(
              account.address,
              currentNetworkId,
              balance.rekeyInfo
            );
          patches.set(accountId, {
            balance,
            balanceNetworkId: currentNetworkId,
            isBalanceLoading: false,
            isBackgroundRefreshing: false,
            balanceLastUpdated: now,
            lastError: null,
            balanceError: null,
          });

          // Persist balance to storage asynchronously
          setTimeout(() => {
            void persistBalanceToStorage(
              accountId,
              balance,
              now,
              currentNetworkId,
              () => isCurrentBalanceRequest(accountId, token)
            );
          }, 0);
        }
      }

      // Functional per-account merge into the LATEST state. No await separates
      // the currency check above from this write.
      if (patches.size > 0) {
        set((state) => {
          const nextAccountStates = { ...state.accountStates };
          for (const [accountId, patch] of patches) {
            nextAccountStates[accountId] = {
              ...(nextAccountStates[accountId] ?? createInitialAccountState()),
              ...patch,
            };
          }
          return { accountStates: nextAccountStates };
        });
      }
    },

    // Envoi name management
    loadEnvoiName: async (accountId: string) => {
      // TASK-492: begun before or during a wipe, it names the previous
      // wallet's account; nothing it reads goes into the reset store.
      const epoch = wipeEpoch();
      if (wipedSince(epoch)) return;
      try {
        const { accountStates } = get();
        const accountState =
          accountStates[accountId] || createInitialAccountState();

        // Resolve account fresh from service
        const account = await MultiAccountWalletService.getAccount(accountId);
        if (wipedSince(epoch)) return;

        // Skip if already loading or already has data
        if (accountState.isEnvoiLoading) {
          return;
        }

        // Skip if we already have envoi data (unless it's been more than 5 minutes)
        // Allow reloading if the current value is null (failed previous load)
        if (
          accountState.envoiName !== undefined &&
          accountState.envoiName !== null
        ) {
          return;
        }

        set({
          accountStates: {
            ...accountStates,
            [accountId]: { ...accountState, isEnvoiLoading: true },
          },
        });

        const envoiService = getEnvoi();
        const envoiName =
          (await envoiService?.getName(account.address)) ?? null;
        if (wipedSince(epoch)) return;

        const nextAvatarUrl = envoiName?.avatar ?? undefined;
        const shouldUpdateAvatar =
          (account.avatarUrl ?? undefined) !== nextAvatarUrl;
        const avatarUpdatedAt = nextAvatarUrl
          ? new Date().toISOString()
          : undefined;

        set((state) => {
          const currentAccountState =
            state.accountStates[accountId] || createInitialAccountState();
          const nextAccountStates = {
            ...state.accountStates,
            [accountId]: {
              ...currentAccountState,
              envoiName,
              isEnvoiLoading: false,
            },
          };

          if (!shouldUpdateAvatar || !state.wallet) {
            return { accountStates: nextAccountStates };
          }

          const accountIndex = state.wallet.accounts.findIndex(
            (candidate) => candidate.id === accountId
          );

          if (accountIndex === -1) {
            return { accountStates: nextAccountStates };
          }

          const updatedAccounts = [...state.wallet.accounts];
          updatedAccounts[accountIndex] = {
            ...updatedAccounts[accountIndex],
            avatarUrl: nextAvatarUrl,
            avatarUpdatedAt,
          } as (typeof updatedAccounts)[number];

          return {
            accountStates: nextAccountStates,
            wallet: { ...state.wallet, accounts: updatedAccounts },
          };
        });

        if (shouldUpdateAvatar) {
          const updatedAccount = {
            id: account.id,
            avatarUrl: nextAvatarUrl,
            avatarUpdatedAt,
          };
          await MultiAccountWalletService.updateAccountMetadata(updatedAccount);
        }
      } catch (error) {
        if (wipedSince(epoch)) return;
        const { accountStates } = get();
        set({
          accountStates: {
            ...accountStates,
            [accountId]: {
              ...accountStates[accountId],
              isEnvoiLoading: false,
            },
          },
        });
        console.error('Failed to load Envoi name:', error);
      }
    },

    loadEnvoiNamesBatch: async (accountIds: string[]) => {
      const epoch = wipeEpoch();
      if (wipedSince(epoch)) return;
      try {
        if (!accountIds.length) return;

        const { accountStates } = get();

        // Filter accounts that need loading
        const accountsToLoad: { id: string; address: string }[] = [];

        for (const accountId of accountIds) {
          const accountState =
            accountStates[accountId] || createInitialAccountState();

          // Skip if already loading or already has data
          if (
            accountState.isEnvoiLoading ||
            accountState.envoiName !== undefined
          ) {
            continue;
          }

          try {
            const account =
              await MultiAccountWalletService.getAccount(accountId);
            accountsToLoad.push({ id: accountId, address: account.address });
          } catch (error) {
            console.warn(
              '[WalletStore] Failed to get account for batch load',
              { accountId },
              error
            );
          }
        }

        if (accountsToLoad.length === 0) {
          console.log('[WalletStore] loadEnvoiNamesBatch no accounts to load');
          return;
        }

        console.log('[WalletStore] loadEnvoiNamesBatch start', {
          count: accountsToLoad.length,
        });

        if (wipedSince(epoch)) return;
        // Mark all as loading
        const updatedStates = { ...get().accountStates };
        for (const { id } of accountsToLoad) {
          const currentState = updatedStates[id] || createInitialAccountState();
          updatedStates[id] = { ...currentState, isEnvoiLoading: true };
        }
        set({ accountStates: updatedStates });

        // Batch resolve names
        const envoiService = getEnvoi();
        const addresses = accountsToLoad.map((acc) => acc.address);
        const results = (await envoiService?.getNames(addresses)) ?? new Map();

        console.log('[WalletStore] loadEnvoiNamesBatch results', {
          count: results.size,
        });

        const finalStates = { ...get().accountStates };
        const metadataUpdates: {
          accountId: string;
          nextAvatarUrl: string | undefined;
          avatarUpdatedAt?: string;
        }[] = [];
        const accountMetadataMap: Record<string, AccountMetadata> = {};

        for (const { id, address } of accountsToLoad) {
          const envoiName = results.get(address) || null;
          const currentState = finalStates[id] || createInitialAccountState();
          finalStates[id] = {
            ...currentState,
            envoiName,
            isEnvoiLoading: false,
          };

          try {
            const accountMetadata =
              await MultiAccountWalletService.getAccount(id);
            accountMetadataMap[id] = accountMetadata;
            const nextAvatarUrl = envoiName?.avatar ?? undefined;
            if ((accountMetadata.avatarUrl ?? undefined) !== nextAvatarUrl) {
              metadataUpdates.push({
                accountId: id,
                nextAvatarUrl,
                avatarUpdatedAt: nextAvatarUrl
                  ? new Date().toISOString()
                  : undefined,
              });
            }
          } catch (error) {
            console.warn(
              '[WalletStore] Failed to load account metadata for avatar update',
              { accountId: id },
              error
            );
          }
        }

        const metadataUpdateMap = new Map(
          metadataUpdates.map((update) => [update.accountId, update])
        );

        if (wipedSince(epoch)) return;
        set((state) => {
          const nextAccountStates = { ...state.accountStates, ...finalStates };

          if (!state.wallet || metadataUpdates.length === 0) {
            return { accountStates: nextAccountStates };
          }

          let accountsChanged = false;
          const updatedAccounts = state.wallet.accounts.map((acc) => {
            const update = metadataUpdateMap.get(acc.id);

            if (!update) {
              return acc;
            }

            accountsChanged = true;
            return {
              ...acc,
              avatarUrl: update.nextAvatarUrl,
              avatarUpdatedAt: update.avatarUpdatedAt,
            } as typeof acc;
          });

          if (!accountsChanged) {
            return { accountStates: nextAccountStates };
          }

          return {
            accountStates: nextAccountStates,
            wallet: { ...state.wallet, accounts: updatedAccounts },
          };
        });

        if (metadataUpdates.length > 0) {
          await Promise.all(
            metadataUpdates.map(async (update) => {
              const baseMetadata = accountMetadataMap[update.accountId];
              if (!baseMetadata) {
                return;
              }

              const updatedAccount = {
                id: baseMetadata.id,
                avatarUrl: update.nextAvatarUrl,
                avatarUpdatedAt: update.avatarUpdatedAt,
              };

              await MultiAccountWalletService.updateAccountMetadata(
                updatedAccount
              );
            })
          );
        }
      } catch (error) {
        console.error('[WalletStore] loadEnvoiNamesBatch error', error);
        if (wipedSince(epoch)) return;

        // Clear loading states on error
        const errorStates = { ...get().accountStates };
        for (const accountId of accountIds) {
          const currentState = errorStates[accountId];
          if (currentState) {
            errorStates[accountId] = { ...currentState, isEnvoiLoading: false };
          }
        }
        set({ accountStates: errorStates });
      }
    },

    refreshAllEnvoiNames: async () => {
      const { wallet, loadEnvoiNamesBatch } = get();
      if (!wallet) return;

      const accountIds = wallet.accounts.map((account) => account.id);
      console.log('[WalletStore] refreshAllEnvoiNames batch', {
        accounts: accountIds.length,
      });
      await loadEnvoiNamesBatch(accountIds);
    },

    // Wallet settings
    updateWalletSettings: async (settingsUpdate: Partial<WalletSettings>) => {
      try {
        const { wallet } = get();
        if (!wallet) return;

        const updatedWallet = {
          ...wallet,
          settings: { ...wallet.settings, ...settingsUpdate },
        };

        set({ wallet: updatedWallet });

        // TODO: Implement server-side settings update
        // await MultiAccountWalletService.updateWalletSettings(settingsUpdate);
      } catch (error) {
        // Revert on error
        await get().refresh();
        throw error;
      }
    },

    // Token metadata cache management
    loadTokenMetadata: async (contractIds: number[]) => {
      try {
        const { tokenMetadataCache, pendingTokenRequests } = get();

        // Filter out already cached or pending tokens
        const uncachedContractIds = contractIds.filter(
          (id) => !tokenMetadataCache[id] && !pendingTokenRequests.has(id)
        );

        if (uncachedContractIds.length === 0) {
          return;
        }

        // Mark tokens as pending
        const newPendingRequests = new Set(pendingTokenRequests);
        uncachedContractIds.forEach((id) => newPendingRequests.add(id));

        set({
          pendingTokenRequests: newPendingRequests,
        });

        // Fetch token metadata
        const mimirService = MimirApiService.forNetwork(
          networkWithCapability('mimir')
        );
        if (!mimirService)
          throw new Error('Mimir is unavailable on this network');
        const response =
          await mimirService.getArc200TokensMetadata(uncachedContractIds);

        // Update cache with new tokens
        const updatedCache = { ...tokenMetadataCache };
        const updatedPendingRequests = new Set(newPendingRequests);

        response.tokens.forEach((token) => {
          updatedCache[token.contractId] = token;
          updatedPendingRequests.delete(token.contractId);
        });

        // Mark remaining tokens as failed (remove from pending)
        uncachedContractIds.forEach((id) => {
          updatedPendingRequests.delete(id);
        });

        set({
          tokenMetadataCache: updatedCache,
          pendingTokenRequests: updatedPendingRequests,
        });
      } catch (error) {
        console.error('Failed to load token metadata:', error);

        // Clear pending requests on error
        const { pendingTokenRequests } = get();
        const updatedPendingRequests = new Set(pendingTokenRequests);
        contractIds.forEach((id) => updatedPendingRequests.delete(id));

        set({
          pendingTokenRequests: updatedPendingRequests,
        });
      }
    },

    getTokenMetadata: (contractId: number) => {
      const { tokenMetadataCache } = get();
      return tokenMetadataCache[contractId] || null;
    },

    loadAssetMetadata: async (assetIds: number[]) => {
      const networkService = NetworkService.getInstance();
      const networkId = networkService.getCurrentNetworkId();
      const keyFor = (id: number) => `${networkId}:${id}`;

      try {
        const { assetMetadataCache, pendingAssetRequests } = get();

        // Filter out invalid, already-cached, or in-flight asset IDs (scoped to
        // the current network so a switch can't reuse another network's params)
        const uncachedAssetIds = assetIds.filter(
          (id) =>
            id > 0 &&
            !assetMetadataCache[keyFor(id)] &&
            !pendingAssetRequests.has(keyFor(id))
        );

        if (uncachedAssetIds.length === 0) {
          return;
        }

        // Mark as pending
        const newPendingRequests = new Set(pendingAssetRequests);
        uncachedAssetIds.forEach((id) => newPendingRequests.add(keyFor(id)));
        set({ pendingAssetRequests: newPendingRequests });

        // Resolve params (NetworkService prefers its immutable-params cache)
        const resolved = await Promise.all(
          uncachedAssetIds.map(async (id) => ({
            id,
            params: await networkService.getCachedAssetParams(id),
          }))
        );

        // Discard results if the network switched mid-flight —
        // getCachedAssetParams resolves against the now-current network, so the
        // params wouldn't belong to the network we started for.
        const stillCurrent = networkService.getCurrentNetworkId() === networkId;

        // Re-read state after the await so we don't clobber concurrent updates
        const current = get();
        const updatedCache = { ...current.assetMetadataCache };
        const updatedPendingRequests = new Set(current.pendingAssetRequests);
        resolved.forEach(({ id, params }) => {
          if (params && stillCurrent) {
            updatedCache[keyFor(id)] = params;
          }
          updatedPendingRequests.delete(keyFor(id));
        });

        set({
          assetMetadataCache: updatedCache,
          pendingAssetRequests: updatedPendingRequests,
        });
      } catch (error) {
        console.error('Failed to load asset metadata:', error);

        // Clear pending on error so a later call can retry
        const { pendingAssetRequests } = get();
        const updatedPendingRequests = new Set(pendingAssetRequests);
        assetIds.forEach((id) => updatedPendingRequests.delete(keyFor(id)));
        set({ pendingAssetRequests: updatedPendingRequests });
      }
    },

    getAssetMetadata: (assetId: number) => {
      const networkId = NetworkService.getInstance().getCurrentNetworkId();
      const { assetMetadataCache } = get();
      return assetMetadataCache[`${networkId}:${assetId}`] || null;
    },

    // Multi-network view mode management
    setViewMode: async (mode: 'single-network' | 'multi-network') => {
      const { viewMode: currentMode, wallet } = get();

      if (currentMode === mode) {
        return; // Already in this mode
      }

      set({ viewMode: mode });

      // Load appropriate cached data for the new mode
      if (wallet) {
        const networkService = NetworkService.getInstance();
        const currentNetwork = networkService.getCurrentNetworkId();

        if (mode === 'multi-network') {
          // Load multi-network cached data
          const multiCache = await loadPersistedMultiNetworkBalanceCache();
          const updatedStates = { ...get().accountStates };

          wallet.accounts.forEach((account) => {
            const cacheKey = getMultiNetworkCacheKey(account.id);
            const cachedData = multiCache[cacheKey];

            if (cachedData) {
              updatedStates[account.id] = {
                ...updatedStates[account.id],
                multiNetworkBalance: cachedData.balance,
                multiNetworkBalanceLastUpdated: cachedData.lastUpdated,
              };
            }
          });

          set({ accountStates: updatedStates });
        } else {
          // Load single-network cached data
          const hydrationEpoch = balanceEpoch;
          const singleCache = await loadPersistedBalanceCache();
          if (!isHydrationCurrent(currentNetwork, hydrationEpoch)) return;
          const updatedStates = { ...get().accountStates };

          wallet.accounts.forEach((account) => {
            const cacheKey = getSingleNetworkCacheKey(
              account.id,
              currentNetwork
            );
            const cachedData = singleCache[cacheKey];

            if (cachedData && cachedData.networkId === currentNetwork) {
              updatedStates[account.id] = {
                ...updatedStates[account.id],
                balance: cachedData.balance,
                balanceNetworkId: cachedData.networkId,
                balanceLastUpdated: cachedData.lastUpdated,
              };
            }
          });

          set({ accountStates: updatedStates });
        }
      }
    },

    toggleViewMode: async () => {
      const { viewMode, setViewMode } = get();
      const newMode =
        viewMode === 'single-network' ? 'multi-network' : 'single-network';
      await setViewMode(newMode);
    },

    setAssetNetworkFilter: async (filter: 'all' | 'voi' | 'algorand') => {
      set({ assetNetworkFilter: filter });

      // Persist to AsyncStorage
      try {
        await AsyncStorage.setItem('@wallet-asset-network-filter', filter);
      } catch (error) {
        console.error('Failed to persist asset network filter:', error);
      }
    },

    loadMultiNetworkBalance: async (
      accountId: string,
      forceRefresh = false
    ) => {
      // TASK-492: none starts during a wipe (the account is the previous wallet's).
      if (wipedSince(wipeEpoch())) return;
      // 0 = not yet issued; see nextMultiNetworkRequest.
      let requestToken = 0;
      try {
        const { accountStates, tokenMappings } = get();
        const accountState =
          accountStates[accountId] || createInitialAccountState();

        // Define cache expiry time
        const CACHE_EXPIRY_MS = 30 * 1000; // 30 seconds
        const now = Date.now();
        const isCacheExpired =
          now - accountState.multiNetworkBalanceLastUpdated > CACHE_EXPIRY_MS;
        const hasExistingBalance = !!accountState.multiNetworkBalance;

        // Use cache if available and not expired
        if (!forceRefresh && hasExistingBalance && !isCacheExpired) {
          return;
        }

        requestToken = nextMultiNetworkRequest(accountId);

        // Get account address
        const account = await MultiAccountWalletService.getAccount(accountId);

        // Same reasoning as the transaction loaders: re-check freshness before
        // any write, or a stale request re-raises the loading flag and its own
        // response is then discarded, stranding the UI in a spinner.
        if (!isLatestMultiNetworkRequest(accountId, requestToken)) return;

        // Determine loading state based on cache availability
        const shouldShowLoading = !hasExistingBalance || forceRefresh;

        // Set loading state
        set({
          accountStates: {
            ...get().accountStates,
            [accountId]: {
              ...(get().accountStates[accountId] ?? accountState),
              isMultiNetworkBalanceLoading: shouldShowLoading,
              lastError: null,
              multiNetworkBalanceError: null,
            },
          },
        });

        // Ensure token mappings are loaded
        if (tokenMappings.length === 0) {
          await get().loadTokenMappings();
        }

        // Fetch multi-network balance
        const multiNetworkBalance =
          await MultiNetworkBalanceService.getAggregatedBalance(
            account.address
          );

        if (!isLatestMultiNetworkRequest(accountId, requestToken)) return;

        set({
          accountStates: {
            ...get().accountStates,
            [accountId]: {
              ...get().accountStates[accountId],
              multiNetworkBalance,
              isMultiNetworkBalanceLoading: false,
              multiNetworkBalanceLastUpdated: now,
            },
          },
        });

        // Persist the multi-network balance cache
        const persistEpoch = wipeEpoch();
        setTimeout(() => {
          persistMultiNetworkBalanceToStorage(
            accountId,
            multiNetworkBalance,
            now,
            persistEpoch
          );
        }, 0);
      } catch (error) {
        // A superseded request must not replace a newer success with an error.
        if (
          requestToken &&
          !isLatestMultiNetworkRequest(accountId, requestToken)
        ) {
          console.error(
            '[WalletStore] Stale multi-network balance load failed:',
            redactError(error)
          );
          return;
        }
        const { accountStates } = get();
        const accountState =
          accountStates[accountId] || createInitialAccountState();
        set({
          accountStates: {
            ...accountStates,
            [accountId]: {
              ...accountState,
              lastError:
                error instanceof Error
                  ? error.message
                  : 'Failed to load multi-network balance',
              multiNetworkBalanceError:
                error instanceof Error
                  ? error.message
                  : 'Failed to load multi-network balance',
              isMultiNetworkBalanceLoading: false,
            },
          },
        });
        console.error(
          '[WalletStore] Failed to load multi-network balance:',
          redactError(error)
        );
      }
    },

    loadTokenMappings: async (forceRefresh = false) => {
      try {
        const { isTokenMappingsLoading } = get();

        // Prevent concurrent loading
        if (isTokenMappingsLoading) {
          return;
        }

        set({ isTokenMappingsLoading: true });

        const mappings =
          await tokenMappingService.getTokenMappings(forceRefresh);

        set({
          tokenMappings: mappings,
          isTokenMappingsLoading: false,
        });

        console.log(`[WalletStore] Loaded ${mappings.length} token mappings`);
      } catch (error) {
        set({ isTokenMappingsLoading: false });
        console.error('[WalletStore] Failed to load token mappings:', error);
        throw error;
      }
    },

    refreshTokenMappings: async () => {
      await get().loadTokenMappings(true);
    },

    // Asset filter and sort management
    setAssetSortBy: async (sortBy: AssetSortBy) => {
      set({ assetSortBy: sortBy });
      try {
        await AssetFilterStorage.saveAssetSortBy(sortBy);
      } catch (error) {
        console.error('Failed to persist asset sort by:', error);
      }
    },

    setAssetSortOrder: async (sortOrder: AssetSortOrder) => {
      set({ assetSortOrder: sortOrder });
      try {
        await AssetFilterStorage.saveAssetSortOrder(sortOrder);
      } catch (error) {
        console.error('Failed to persist asset sort order:', error);
      }
    },

    setAssetFilterBalanceThreshold: async (threshold: number | null) => {
      set({ assetFilterBalanceThreshold: threshold });
      try {
        await AssetFilterStorage.saveBalanceThreshold(threshold);
      } catch (error) {
        console.error('Failed to persist balance threshold:', error);
      }
    },

    setAssetFilterValueThreshold: async (threshold: number | null) => {
      set({ assetFilterValueThreshold: threshold });
      try {
        await AssetFilterStorage.saveValueThreshold(threshold);
      } catch (error) {
        console.error('Failed to persist value threshold:', error);
      }
    },

    setAssetNativeTokensFirst: async (nativeFirst: boolean) => {
      set({ assetNativeTokensFirst: nativeFirst });
      try {
        await AssetFilterStorage.saveNativeTokensFirst(nativeFirst);
      } catch (error) {
        console.error('Failed to persist native tokens first:', error);
      }
    },

    loadAssetFilterSettings: async () => {
      try {
        const settings = await AssetFilterStorage.loadAssetFilterSettings();
        set({
          assetSortBy: settings.sortBy,
          assetSortOrder: settings.sortOrder,
          assetFilterBalanceThreshold: settings.balanceThreshold,
          assetFilterValueThreshold: settings.valueThreshold,
          assetNativeTokensFirst: settings.nativeTokensFirst,
        });
      } catch (error) {
        console.error('Failed to load asset filter settings:', error);
      }
    },

    resetAssetFilterSettings: async () => {
      try {
        await AssetFilterStorage.resetAssetFilterSettings();
        set({
          assetSortBy: DEFAULT_ASSET_FILTER_SETTINGS.sortBy,
          assetSortOrder: DEFAULT_ASSET_FILTER_SETTINGS.sortOrder,
          assetFilterBalanceThreshold:
            DEFAULT_ASSET_FILTER_SETTINGS.balanceThreshold,
          assetFilterValueThreshold:
            DEFAULT_ASSET_FILTER_SETTINGS.valueThreshold,
          assetNativeTokensFirst:
            DEFAULT_ASSET_FILTER_SETTINGS.nativeTokensFirst,
        });
      } catch (error) {
        console.error('Failed to reset asset filter settings:', error);
        throw error;
      }
    },

    // UI state actions
    showAccountSelector: () => set({ isAccountSelectorVisible: true }),
    hideAccountSelector: () => set({ isAccountSelectorVisible: false }),

    showAddAccountModal: (accountType?: AccountType) => {
      set({
        isAddAccountModalVisible: true,
        selectedAccountType: accountType || null,
      });
    },

    hideAddAccountModal: () => {
      set({
        isAddAccountModalVisible: false,
        selectedAccountType: null,
      });
    },

    // Error handling
    clearError: () => set({ lastError: null }),

    clearAccountError: (accountId: string) => {
      const { accountStates } = get();
      if (accountStates[accountId]) {
        set({
          accountStates: {
            ...accountStates,
            [accountId]: {
              ...accountStates[accountId],
              lastError: null,
              balanceError: null,
              transactionsError: null,
              multiNetworkBalanceError: null,
            },
          },
        });
      }
    },

    // Cache management
    clearSingleNetworkCache: async (accountId?: string) => {
      try {
        // TASK-59: every clear runs on the balance-cache chain, so a write
        // already in setItem finishes first instead of landing over it.
        //
        // The per-account clear also invalidates that account's in-flight
        // fetches: it discards the account's balance, so a deferred persist
        // queued behind it must skip (re-checked right before the write)
        // rather than re-add the entry. The all-accounts clear deliberately
        // does NOT invalidate balance fetches: its caller is
        // networkStore.switchNetwork, which already invalidated every
        // old-network fetch BEFORE switching, and runs this clear AFTER the
        // switch — invalidating here would also drop legitimate loads already
        // issued for the new network. Transaction loads are superseded here
        // instead, in the same tick as the network is published, before any
        // load for the new network can start.
        if (accountId) {
          invalidateAccountBalanceRequests(accountId);
        }

        if (accountId) {
          // Clear cache for specific account across all networks
          await enqueueBalanceCacheOp(async () => {
            const cache = await loadPersistedBalanceCache();
            const filteredCache: Record<string, PersistedBalanceData> = {};
            Object.entries(cache).forEach(([key, value]) => {
              if (!key.startsWith(`${accountId}_single_`)) {
                filteredCache[key] = value;
              }
            });
            await persistBalanceCache(filteredCache);
          });

          // Also clear from state
          const { accountStates } = get();
          if (accountStates[accountId]) {
            set({
              accountStates: {
                ...accountStates,
                [accountId]: {
                  ...accountStates[accountId],
                  balance: undefined,
                  balanceNetworkId: undefined,
                  balanceLastUpdated: 0,
                },
              },
            });
          }
        } else {
          // Clear ALL single-network account balances and transaction history
          // from state first, synchronously, BUT preserve multi-network
          // balance since that's network-independent. The network store
          // publishes the new network just before calling this, so the old
          // network's balances and transactions must be gone in the same
          // tick, before any await, or a render in between shows them under
          // the new network's token and icon. Every in-flight transaction load
          // was issued on the old network, so it is superseded here and can
          // commit nothing.
          supersedeAll(transactionsRequestSeq);
          const { accountStates } = get();
          const updatedStates: Record<string, AccountUIState> = {};
          Object.keys(accountStates).forEach((id) => {
            updatedStates[id] = {
              ...accountStates[id],
              balance: undefined, // Clear single-network balance
              balanceNetworkId: undefined,
              balanceLastUpdated: 0,
              isBalanceLoading: false,
              recentTransactions: [],
              recentTransactionsScope: null,
              transactionsPagination: { hasMore: true, isLoadingMore: false },
              assetTransactionsPagination: undefined,
              transactionsError: null,
              isTransactionsLoading: false,
              transactionsLoadScope: null,
              // Keep multiNetworkBalance and multiNetworkBalanceLastUpdated intact
            };
          });
          set({ accountStates: updatedStates });

          // Then clear the persisted single-network cache.
          await enqueueBalanceCacheOp(() =>
            AsyncStorage.removeItem(BALANCE_CACHE_KEY)
          );
        }

        console.log(
          '[WalletStore] Cleared single-network cache',
          accountId ? `for ${accountId}` : '(all)'
        );
      } catch (error) {
        console.error(
          '[WalletStore] Failed to clear single-network cache:',
          error
        );
      }
    },

    clearMultiNetworkCache: async (accountId?: string) => {
      try {
        const cache = await loadPersistedMultiNetworkBalanceCache();

        if (accountId) {
          // Clear cache for specific account
          const cacheKey = getMultiNetworkCacheKey(accountId);
          const filteredCache = { ...cache };
          delete filteredCache[cacheKey];
          await persistMultiNetworkBalanceCache(filteredCache);

          // Also clear from state
          const { accountStates } = get();
          if (accountStates[accountId]) {
            set({
              accountStates: {
                ...accountStates,
                [accountId]: {
                  ...accountStates[accountId],
                  multiNetworkBalance: undefined,
                  multiNetworkBalanceLastUpdated: 0,
                },
              },
            });
          }
        } else {
          // Clear all multi-network cache
          await AsyncStorage.removeItem(MULTI_NETWORK_BALANCE_CACHE_KEY);
        }

        console.log(
          '[WalletStore] Cleared multi-network cache',
          accountId ? `for ${accountId}` : '(all)'
        );
      } catch (error) {
        console.error(
          '[WalletStore] Failed to clear multi-network cache:',
          error
        );
      }
    },

    clearAllBalanceCache: async () => {
      try {
        // Same chain + invalidation as clearSingleNetworkCache (TASK-59).
        invalidateBalanceRequests();
        await Promise.all([
          enqueueBalanceCacheOp(() =>
            AsyncStorage.removeItem(BALANCE_CACHE_KEY)
          ),
          AsyncStorage.removeItem(MULTI_NETWORK_BALANCE_CACHE_KEY),
        ]);

        // Clear all balance state
        const { accountStates } = get();
        const clearedStates: Record<string, AccountUIState> = {};
        Object.keys(accountStates).forEach((accountId) => {
          clearedStates[accountId] = {
            ...accountStates[accountId],
            balance: undefined,
            balanceNetworkId: undefined,
            balanceLastUpdated: 0,
            multiNetworkBalance: undefined,
            multiNetworkBalanceLastUpdated: 0,
          };
        });

        set({ accountStates: clearedStates });
        console.log('[WalletStore] Cleared all balance cache');
      } catch (error) {
        console.error(
          '[WalletStore] Failed to clear all balance cache:',
          error
        );
      }
    },
  }))
);

//
// Selector hooks for specific data
// IMPORTANT: Avoid creating new arrays/objects on each selector call.
// React 18 verifies that getSnapshot returns a cached value between calls.
// Returning newly-allocated objects will trigger
// "The result of getSnapshot should be cached" and can cause render loops.

// Stable empty references used when store data is not available yet
const EMPTY_ACCOUNTS: AccountMetadata[] = [];
const EMPTY_STANDARD_ACCOUNTS: StandardAccountMetadata[] = [];
const EMPTY_WATCH_ACCOUNTS: WatchAccountMetadata[] = [];
const EMPTY_REKEYED_ACCOUNTS: RekeyedAccountMetadata[] = [];
// Signable accounts are those that can directly sign transactions (STANDARD or LEDGER)
const EMPTY_SIGNABLE_ACCOUNTS: (
  StandardAccountMetadata | LedgerAccountMetadata
)[] = [];
const EMPTY_ACCOUNT_UI_STATE: Readonly<AccountUIState> = Object.freeze({
  isLoading: false,
  lastError: null,
  balanceError: null,
  transactionsError: null,
  multiNetworkBalanceError: null,
  recentTransactions: [],
  recentTransactionsScope: null,
  isBalanceLoading: false,
  isBackgroundRefreshing: false,
  balanceLastUpdated: 0,
  isTransactionsLoading: false,
  transactionsLoadScope: null,
  envoiName: null,
  isEnvoiLoading: false,
  multiNetworkBalance: undefined,
  isMultiNetworkBalanceLoading: false,
  multiNetworkBalanceLastUpdated: 0,
});

// Cache filtered account lists by wallet object identity to keep references stable
let lastWalletForDerived: Wallet | null | undefined = undefined;
let cachedStandardAccounts: StandardAccountMetadata[] = EMPTY_STANDARD_ACCOUNTS;
let cachedWatchAccounts: WatchAccountMetadata[] = EMPTY_WATCH_ACCOUNTS;
let cachedRekeyedAccounts: RekeyedAccountMetadata[] = EMPTY_REKEYED_ACCOUNTS;
let cachedSignableAccounts: (
  StandardAccountMetadata | LedgerAccountMetadata
)[] = EMPTY_SIGNABLE_ACCOUNTS;

function ensureDerivedAccountCaches(wallet: Wallet | null | undefined) {
  if (wallet === lastWalletForDerived) return;
  lastWalletForDerived = wallet;

  if (!wallet) {
    cachedStandardAccounts = EMPTY_STANDARD_ACCOUNTS;
    cachedWatchAccounts = EMPTY_WATCH_ACCOUNTS;
    cachedRekeyedAccounts = EMPTY_REKEYED_ACCOUNTS;
    cachedSignableAccounts = EMPTY_SIGNABLE_ACCOUNTS;
    return;
  }

  const accounts = wallet.accounts;
  cachedStandardAccounts = accounts.filter(
    (acc) => acc.type === AccountType.STANDARD
  ) as StandardAccountMetadata[];
  cachedWatchAccounts = accounts.filter(
    (acc) => acc.type === AccountType.WATCH
  ) as WatchAccountMetadata[];
  cachedRekeyedAccounts = accounts.filter(
    (acc) => acc.type === AccountType.REKEYED
  ) as RekeyedAccountMetadata[];
  cachedSignableAccounts = accounts.filter(
    (acc) =>
      acc.type === AccountType.STANDARD || acc.type === AccountType.LEDGER
  ) as (StandardAccountMetadata | LedgerAccountMetadata)[];
}

export const useActiveAccount = () =>
  useWalletStore((state) => {
    if (!state.wallet) return null;
    return (
      state.wallet.accounts.find(
        (acc) => acc.id === state.wallet?.activeAccountId
      ) || null
    );
  });

export const useAccounts = () =>
  useWalletStore((state) => state.wallet?.accounts ?? EMPTY_ACCOUNTS);

export const useStandardAccounts = () =>
  useWalletStore((state) => {
    ensureDerivedAccountCaches(state.wallet);
    return cachedStandardAccounts;
  });

export const useWatchAccounts = () =>
  useWalletStore((state) => {
    ensureDerivedAccountCaches(state.wallet);
    return cachedWatchAccounts;
  });

export const useRekeyedAccounts = () =>
  useWalletStore((state) => {
    ensureDerivedAccountCaches(state.wallet);
    return cachedRekeyedAccounts;
  });

// Signable accounts are those that can directly sign transactions (STANDARD or LEDGER)
// Used in airgap/signer mode to filter out watch, rekeyed, and remote signer accounts
export const useSignableAccounts = () =>
  useWalletStore((state) => {
    ensureDerivedAccountCaches(state.wallet);
    return cachedSignableAccounts;
  });

export const useAccountState = (accountId: string) =>
  useWalletStore(
    (state) => state.accountStates[accountId] ?? EMPTY_ACCOUNT_UI_STATE
  );

export const useWalletSettings = () =>
  useWalletStore((state) => state.wallet?.settings);

export const useIsWalletInitialized = () =>
  useWalletStore((state) => state.isInitialized);

export const useWalletError = () => useWalletStore((state) => state.lastError);

// Set up event listener for transaction success notifications
if (typeof document !== 'undefined') {
  document.addEventListener('transactionSuccess', (event) => {
    const { fromAddress, toAddress } = (event as CustomEvent).detail;
    const store = useWalletStore.getState();

    if (store.wallet) {
      // Find accounts that match the transaction addresses and refresh their balances
      const accountsToRefresh = store.wallet.accounts.filter(
        (account) =>
          account.address === fromAddress || account.address === toAddress
      );

      accountsToRefresh.forEach((account) => {
        store.loadAccountBalance(account.id, true); // Force refresh after transaction
      });
    }
  });
}

// Cache for account balance results to keep references stable
const accountBalanceCache = new Map<
  string,
  {
    accountState: AccountUIState;
    result: {
      balance: AccountBalance | undefined;
      isLoading: boolean;
      isBackgroundRefreshing: boolean;
      error: string | null;
      reload: () => Promise<void>;
    };
  }
>();

// Stable reload functions cache for balance
const balanceReloadFunctions = new Map<string, () => Promise<void>>();

// Balance-specific hooks
export const useAccountBalance = (accountId: string) =>
  useWalletStore((state) => {
    const accountState =
      state.accountStates[accountId] ?? EMPTY_ACCOUNT_UI_STATE;

    // Check if we have a cached result for this account and state
    const cached = accountBalanceCache.get(accountId);
    if (cached && cached.accountState === accountState) {
      return cached.result;
    }

    // Get or create stable reload function
    let reloadFunction = balanceReloadFunctions.get(accountId);
    if (!reloadFunction) {
      reloadFunction = () => state.loadAccountBalance(accountId);
      balanceReloadFunctions.set(accountId, reloadFunction);
    }

    // Create new result and cache it
    const result = Object.freeze({
      balance: accountState.balance,
      isLoading: accountState.isBalanceLoading,
      isBackgroundRefreshing: accountState.isBackgroundRefreshing,
      // Balance-scoped (TASK-40): `lastError` is clobbered by every other
      // loader, so it cannot drive a balance error state.
      error: accountState.balanceError,
      reload: reloadFunction,
    });

    accountBalanceCache.set(accountId, { accountState, result });
    return result;
  });

// Cached empty balance object to prevent re-renders
const EMPTY_BALANCE_STATE = Object.freeze({
  balance: undefined,
  isLoading: false,
  isBackgroundRefreshing: false,
  error: null,
  reload: () => Promise.resolve(),
});

// Cache for active account balance result to keep references stable
let lastActiveAccountId: string | undefined = undefined;
let lastAccountState: AccountUIState | undefined = undefined;
let cachedActiveAccountBalance: {
  balance: AccountBalance | undefined;
  isLoading: boolean;
  isBackgroundRefreshing: boolean;
  error: string | null;
  reload: () => Promise<void>;
} = EMPTY_BALANCE_STATE;

// Stable reload function for active account, and the account it is bound to.
// The binding is tracked separately from `lastActiveAccountId` (which is
// reassigned just before the rebind check below): comparing against that just-
// assigned id was always false, so the reload stayed bound to the FIRST active
// account forever and pull-to-refresh after an account switch reloaded the wrong
// account (GH #12 / TASK-390).
let activeAccountReloadFunction: (() => Promise<void>) | null = null;
let activeAccountReloadAccountId: string | undefined = undefined;

export const useActiveAccountBalance = () =>
  useWalletStore((state) => {
    const activeAccount = state.wallet?.accounts.find(
      (acc) => acc.id === state.wallet?.activeAccountId
    );

    if (!activeAccount) {
      // Reset cache if no active account
      lastActiveAccountId = undefined;
      lastAccountState = undefined;
      cachedActiveAccountBalance = EMPTY_BALANCE_STATE;
      return EMPTY_BALANCE_STATE;
    }

    const accountState =
      state.accountStates[activeAccount.id] ?? EMPTY_ACCOUNT_UI_STATE;

    // Only create new object if the account ID or account state has changed
    if (
      lastActiveAccountId !== activeAccount.id ||
      lastAccountState !== accountState
    ) {
      lastActiveAccountId = activeAccount.id;
      lastAccountState = accountState;

      // Create or reuse stable reload function, rebinding on account switch.
      if (
        !activeAccountReloadFunction ||
        activeAccountReloadAccountId !== activeAccount.id
      ) {
        const reloadAccountId = activeAccount.id;
        activeAccountReloadAccountId = reloadAccountId;
        activeAccountReloadFunction = () =>
          useWalletStore.getState().loadAccountBalance(reloadAccountId);
      }

      cachedActiveAccountBalance = Object.freeze({
        balance: accountState.balance,
        isLoading: accountState.isBalanceLoading,
        isBackgroundRefreshing: accountState.isBackgroundRefreshing,
        error: accountState.balanceError,
        reload: activeAccountReloadFunction,
      });
    }

    return cachedActiveAccountBalance;
  });

// Hook for refreshing all balances - useful for pull-to-refresh
export const useRefreshAllBalances = () =>
  useWalletStore((state) => state.refreshAllBalances);

// Function to clear all UI caches - useful after importing new accounts
export const clearWalletUICache = () => {
  console.log('[WalletStore] Clearing UI caches');
  accountBalanceCache.clear();
  balanceReloadFunctions.clear();
  envoiNameCache.clear();
  multiNetworkBalanceCache.clear();
  multiNetworkReloadFunctions.clear();

  // Reset active account cache
  lastActiveAccountId = undefined;
  lastAccountState = undefined;
  cachedActiveAccountBalance = EMPTY_BALANCE_STATE;
  activeAccountReloadFunction = null;
  activeAccountReloadAccountId = undefined;
};

// Cache for Envoi name results to keep references stable
const envoiNameCache = new Map<
  string,
  {
    accountState: AccountUIState;
    result: {
      nameInfo: EnvoiNameInfo | null;
      isLoading: boolean;
      reload: () => Promise<void>;
    };
  }
>();

// Stable reload functions cache
const envoiReloadFunctions = new Map<string, () => Promise<void>>();

// Envoi name-specific hooks
export const useAccountEnvoiName = (accountId: string) =>
  useWalletStore((state) => {
    const accountState =
      state.accountStates[accountId] ?? EMPTY_ACCOUNT_UI_STATE;

    // Check if we have a cached result for this account and state
    const cached = envoiNameCache.get(accountId);
    if (cached && cached.accountState === accountState) {
      return cached.result;
    }

    // Get or create stable reload function
    let reloadFunction = envoiReloadFunctions.get(accountId);
    if (!reloadFunction) {
      reloadFunction = () => state.loadEnvoiName(accountId);
      envoiReloadFunctions.set(accountId, reloadFunction);
    }

    // Create new result and cache it
    const result = Object.freeze({
      nameInfo: accountState.envoiName ?? null,
      isLoading: accountState.isEnvoiLoading,
      reload: reloadFunction,
    });

    envoiNameCache.set(accountId, { accountState, result });
    return result;
  });

// Hook for refreshing all Envoi names
export const useRefreshAllEnvoiNames = () =>
  useWalletStore((state) => state.refreshAllEnvoiNames);

// Multi-network view mode hooks
export const useViewMode = () => useWalletStore((state) => state.viewMode);

export const useIsMultiNetworkView = () =>
  useWalletStore((state) => state.viewMode === 'multi-network');

export const useAssetNetworkFilter = () =>
  useWalletStore((state) => state.assetNetworkFilter);

export const useTokenMappings = () =>
  useWalletStore((state) => state.tokenMappings);

// Asset filter and sort hooks
export const useAssetSortBy = () =>
  useWalletStore((state) => state.assetSortBy);

export const useAssetSortOrder = () =>
  useWalletStore((state) => state.assetSortOrder);

export const useAssetFilterBalanceThreshold = () =>
  useWalletStore((state) => state.assetFilterBalanceThreshold);

export const useAssetFilterValueThreshold = () =>
  useWalletStore((state) => state.assetFilterValueThreshold);

export const useAssetNativeTokensFirst = () =>
  useWalletStore((state) => state.assetNativeTokensFirst);

// Cache for asset filter settings to keep references stable
let lastAssetFilterSettings: {
  sortBy: AssetSortBy;
  sortOrder: AssetSortOrder;
  balanceThreshold: number | null;
  valueThreshold: number | null;
  nativeTokensFirst: boolean;
} | null = null;

export const useAssetFilterSettings = () =>
  useWalletStore((state) => {
    const currentSettings = {
      sortBy: state.assetSortBy,
      sortOrder: state.assetSortOrder,
      balanceThreshold: state.assetFilterBalanceThreshold,
      valueThreshold: state.assetFilterValueThreshold,
      nativeTokensFirst: state.assetNativeTokensFirst,
    };

    // Only create new object if values actually changed
    if (
      !lastAssetFilterSettings ||
      lastAssetFilterSettings.sortBy !== currentSettings.sortBy ||
      lastAssetFilterSettings.sortOrder !== currentSettings.sortOrder ||
      lastAssetFilterSettings.balanceThreshold !==
        currentSettings.balanceThreshold ||
      lastAssetFilterSettings.valueThreshold !==
        currentSettings.valueThreshold ||
      lastAssetFilterSettings.nativeTokensFirst !==
        currentSettings.nativeTokensFirst
    ) {
      lastAssetFilterSettings = currentSettings;
    }

    return lastAssetFilterSettings;
  });

// Cache for multi-network balance results to keep references stable
const multiNetworkBalanceCache = new Map<
  string,
  {
    accountState: AccountUIState | undefined;
    result: {
      balance: MultiNetworkBalance | undefined;
      isLoading: boolean;
      lastUpdated: number;
      error: string | null;
      reload: () => Promise<void>;
    };
  }
>();

// Stable reload functions for the multi-network balance, keyed by account, so
// the hook result keeps a stable identity across renders.
const multiNetworkReloadFunctions = new Map<string, () => Promise<void>>();

export const useMultiNetworkBalance = (accountId: string) =>
  useWalletStore((state) => {
    const accountState = state.accountStates[accountId];

    // Check if we have a cached result for this account and state
    const cached = multiNetworkBalanceCache.get(accountId);
    if (cached && cached.accountState === accountState) {
      return cached.result;
    }

    let reloadFunction = multiNetworkReloadFunctions.get(accountId);
    if (!reloadFunction) {
      reloadFunction = () => state.loadMultiNetworkBalance(accountId, true);
      multiNetworkReloadFunctions.set(accountId, reloadFunction);
    }

    // Create new result and cache it
    const result = {
      balance: accountState?.multiNetworkBalance,
      isLoading: accountState?.isMultiNetworkBalanceLoading ?? false,
      lastUpdated: accountState?.multiNetworkBalanceLastUpdated ?? 0,
      // TASK-40: this hook previously had no error field at all, so a failed
      // aggregate-balance load was indistinguishable from an empty wallet.
      error: accountState?.multiNetworkBalanceError ?? null,
      reload: reloadFunction,
    } as const;

    multiNetworkBalanceCache.set(accountId, { accountState, result });
    return result;
  });

export type { RekeyState } from '@/services/wallet/rekeyState';

const REKEY_LOADING: RekeyState = Object.freeze({ status: 'loading' });
const REKEY_ERROR: RekeyState = Object.freeze({ status: 'error' });

function selectRekeyState(
  state: WalletState,
  address: string,
  networkId: NetworkId
): RekeyState {
  const account = state.wallet?.accounts.find((a) => a.address === address);
  const ui = account && state.accountStates[account.id];
  // An error from a different network must not describe this request.
  if (!ui || ui.balanceNetworkId !== networkId) return REKEY_LOADING;
  if (ui.balanceError) return REKEY_ERROR;
  if (typeof ui.balance?.rekeyInfo?.isRekeyed !== 'boolean')
    return REKEY_LOADING;
  return deriveRekeyState(
    address,
    ui.balance.rekeyInfo,
    state.wallet!.accounts
  );
}

/** Network-scoped balance snapshot; legacy account authority fields are ignored. */
export function getRekeyState(
  address: string,
  networkId: NetworkId
): RekeyState {
  return selectRekeyState(useWalletStore.getState(), address, networkId);
}

/**
 * Uses the requested network's own cache; fetch failures propagate to callers.
 * A REKEYED record at the signing address counts as a signer only once its
 * own key is probed present, and a probe error propagates too (TASK-425 U3).
 */
export async function getRekeyStateStrict(
  address: string,
  networkId: NetworkId
): Promise<Extract<RekeyState, { status: 'loaded' }>> {
  const info = await NetworkService.getInstance(networkId).getAccountRekeyInfo(
    address,
    true
  );
  const accounts = useWalletStore.getState().wallet?.accounts ?? [];
  const signingAddress = info.isRekeyed ? info.authAddress : address;
  const ownKeyIds = new Set<string>();
  for (const account of accounts) {
    if (
      account.type !== AccountType.REKEYED ||
      account.address !== signingAddress
    )
      continue;
    const custody = await probeOwnKey(account);
    if (custody === 'unresolved') throw new Error('Signer custody unavailable');
    if (custody === 'present') ownKeyIds.add(account.id);
  }
  const state = deriveRekeyState(address, info, accounts, ownKeyIds);
  if (state.status !== 'loaded') throw new Error('Rekey status unavailable');
  return state;
}

// Shallow equality keeps the discriminated result stable across store updates,
// matching the selector idiom without render-time ref mutation (TASK-318).
export const useRekeyState = (address: string, networkId: NetworkId) => {
  useSyncExternalStore(subscribeRekeySigner, () => {
    const result = getRekeyState(address, networkId);
    return result.status === 'loaded' && result.canSign;
  });
  return useWalletStore(
    useShallow((state) => selectRekeyState(state, address, networkId))
  );
};

// TASK-492: forget the previous wallet without persisting. Every in-flight
// balance, multi-network and transactions load is superseded first, so none
// can commit (or persist) into the reset store.
registerWipeReset('wallet', () => {
  // A call after the wipe starts a fresh pass instead of joining one that
  // read the previous wallet.
  walletInitializationPromise = null;
  invalidateBalanceRequests();
  supersedeAll(transactionsRequestSeq);
  supersedeAll(multiNetworkRequestSeq);
  balanceLoadsInFlight.clear();
  forcedBalanceFollowUps.clear();
  clearWalletUICache();
  useWalletStore.setState({
    wallet: null,
    isInitialized: false,
    isLoading: false,
    lastError: null,
    walletLoadFailed: false,
    walletLoadFailures: 0,
    accountStates: {},
    isAccountSelectorVisible: false,
    isAddAccountModalVisible: false,
    selectedAccountType: null,
  });
});
