import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import {
  NetworkId,
  NetworkConfiguration,
  NetworkStatus,
  NetworkState,
  NetworkFeatures,
  NetworkError,
} from '@/types/network';
import {
  getNetworkConfig,
  DEFAULT_NETWORK_ID,
  AVAILABLE_NETWORKS,
  isFeatureAvailable,
} from '@/services/network/config';
import { NetworkService } from '@/services/network';
import { AppStorage } from '@/utils/storage';
import { invalidateBalanceRequests, useWalletStore } from './walletStore';
import { resetClaimableSession } from './claimableStore';

interface NetworkStoreState extends NetworkState {
  // Actions
  switchNetwork: (networkId: NetworkId) => Promise<void>;
  /**
   * The same switch, returning once its turn has committed (preference saved,
   * network published, caches cleared). The health probe that follows runs in
   * the background instead of being awaited.
   */
  switchNetworkTurn: (networkId: NetworkId) => Promise<void>;
  refreshNetworkStatus: (networkId?: NetworkId) => Promise<void>;
  initializeNetwork: () => Promise<void>;

  // Computed properties
  currentNetworkConfig: NetworkConfiguration;
  isCurrentNetworkHealthy: boolean;
}

// Monotonic per-network refresh tokens. A refresh publishes its result only if
// it is still the latest issued for that network — so a slow probe from an
// earlier refresh (e.g. one left in flight across a rapid A→B→A switch, whose
// service-level dedup no longer applies because it now runs on a different
// per-network instance) can't overwrite fresher status for the same network.
const refreshSeq: Partial<Record<NetworkId, number>> = {};

// Serialize preference writes and publication so overlapping switches cannot
// commit out of order. Health checks run outside the turn.
let switchQueueTail: Promise<void> = Promise.resolve();

/**
 * One switch, run on its turn of the queue. Returns true when it switched, false
 * when the store was already on `networkId`.
 */
async function switchUnderTurn(
  networkId: NetworkId,
  get: () => NetworkStoreState,
  set: (partial: Partial<NetworkStoreState>) => void
): Promise<boolean> {
  const state = get();

  if (state.currentNetwork === networkId) {
    return false; // Already on this network
  }

  if (!AVAILABLE_NETWORKS.includes(networkId)) {
    throw new Error(`Network ${networkId} is not available`);
  }

  set({ isSwitching: true });

  try {
    // First invalidate every in-flight balance
    // fetch (TASK-59): one that straddles the switch must not land the old
    // network's balances in the new network's UI or cache — including after
    // a quick A→B→A, where the network id alone would match again.
    invalidateBalanceRequests();

    // Save the network preference to persistent storage
    await AppStorage.saveSelectedNetwork(networkId);
    set({ currentNetwork: networkId });

    // Clear single-network cache when switching networks
    // This prevents wrong network data from being displayed
    try {
      const clearSingleNetworkCache =
        useWalletStore.getState().clearSingleNetworkCache;
      await clearSingleNetworkCache(); // Clear all single-network caches
      console.log(
        '[NetworkStore] Cleared single-network cache after network switch'
      );
    } catch (cacheError) {
      console.warn(
        '[NetworkStore] Failed to clear single-network cache:',
        cacheError
      );
    }
    // The claimable approvals were fetched on the old network.
    resetClaimableSession();

    // Update store state
    set({
      currentNetwork: networkId,
      isSwitching: false,
    });
    return true;
  } catch (error) {
    set({ isSwitching: false });
    const networkError =
      error instanceof NetworkError
        ? error
        : new NetworkError(`Failed to switch to ${networkId}`, networkId);
    throw networkError;
  }
}

/** Run one switch on its turn of the queue; true when it switched. */
async function queueSwitch(
  networkId: NetworkId,
  get: () => NetworkStoreState,
  set: (partial: Partial<NetworkStoreState>) => void
): Promise<boolean> {
  const turn = switchQueueTail;
  let finishTurn!: () => void;
  switchQueueTail = new Promise<void>((resolve) => {
    finishTurn = resolve;
  });
  try {
    await turn;
    return await switchUnderTurn(networkId, get, set);
  } finally {
    finishTurn();
  }
}

export const useNetworkStore = create<NetworkStoreState>()(
  subscribeWithSelector((set, get) => ({
    // Initial state
    currentNetwork: DEFAULT_NETWORK_ID,
    availableNetworks: AVAILABLE_NETWORKS,
    networks: Object.fromEntries(
      AVAILABLE_NETWORKS.map((networkId) => [
        networkId,
        getNetworkConfig(networkId),
      ])
    ) as Record<NetworkId, NetworkConfiguration>,
    status: Object.fromEntries(
      AVAILABLE_NETWORKS.map((networkId) => [
        networkId,
        {
          isConnected: false,
          lastSync: 0,
          algodHeight: 0,
          indexerHealth: false,
          mimirHealth: undefined,
          envoiHealth: undefined,
        } as NetworkStatus,
      ])
    ) as Record<NetworkId, NetworkStatus>,
    isSwitching: false,

    // Computed properties
    get currentNetworkConfig() {
      return get().networks[get().currentNetwork];
    },

    get isCurrentNetworkHealthy() {
      const status = get().status[get().currentNetwork];
      return status.isConnected && status.indexerHealth;
    },

    // Actions
    async initializeNetwork() {
      try {
        // Try to load saved network preference first
        const savedNetworkId = await AppStorage.getSelectedNetwork();

        let networkToUse = DEFAULT_NETWORK_ID;

        // Use saved network if it exists and is valid
        if (savedNetworkId && AVAILABLE_NETWORKS.includes(savedNetworkId)) {
          networkToUse = savedNetworkId;
        }

        if (get().currentNetwork !== networkToUse) invalidateBalanceRequests();

        set({ currentNetwork: networkToUse });

        // Health checks stay off the cold-boot critical path. Selecting the
        // stored id is sufficient for all subsequent getInstance() callers.
        void get().refreshNetworkStatus(networkToUse);

        console.log(`Network store initialized with: ${networkToUse}`);
      } catch (error) {
        console.error('Failed to initialize network store:', error);
        // Fallback to default network on error
        set({ currentNetwork: DEFAULT_NETWORK_ID });
      }
    },

    async switchNetwork(networkId: NetworkId) {
      const switched = await queueSwitch(networkId, get, set);

      if (switched) {
        // Outside the turn: the probe can take ~15s on an unavailable node and
        // must not hold up the next switch.
        await get().refreshNetworkStatus(networkId);
        console.log(`Successfully switched to network: ${networkId}`);
      }
    },

    async switchNetworkTurn(networkId: NetworkId) {
      if (await queueSwitch(networkId, get, set))
        void get().refreshNetworkStatus(networkId);
    },

    async refreshNetworkStatus(networkId?: NetworkId) {
      const targetNetworkId = networkId || get().currentNetwork;

      // Claim the latest refresh token for this network before awaiting.
      const seq = (refreshSeq[targetNetworkId] ?? 0) + 1;
      refreshSeq[targetNetworkId] = seq;
      const isLatest = () => refreshSeq[targetNetworkId] === seq;

      try {
        const networkService = NetworkService.getInstance(targetNetworkId);
        const networkStatus = await networkService.checkNetworkHealth();

        // A newer refresh for this network started while we were probing — its
        // (fresher) result must win, so drop ours instead of overwriting.
        if (!isLatest()) return;

        set((state) => ({
          status: {
            ...state.status,
            [targetNetworkId]: networkStatus,
          },
        }));
      } catch (error) {
        console.error(
          `Failed to refresh network status for ${targetNetworkId}:`,
          error
        );

        if (!isLatest()) return;

        // Set unhealthy status on error
        set((state) => ({
          status: {
            ...state.status,
            [targetNetworkId]: {
              isConnected: false,
              lastSync: Date.now(),
              algodHeight: 0,
              indexerHealth: false,
              mimirHealth: false,
              envoiHealth: false,
            },
          },
        }));
      }
    },
  }))
);

setActiveNetworkResolver(() => useNetworkStore.getState().currentNetwork);

// Computed selectors for better performance
export const useCurrentNetwork = () =>
  useNetworkStore((state) => state.currentNetwork);
export const useCurrentNetworkConfig = () =>
  useNetworkStore((state) => state.networks[state.currentNetwork]);
export const useNetworkStatus = (networkId?: NetworkId) =>
  useNetworkStore((state) => state.status[networkId || state.currentNetwork]);
export const useIsNetworkSwitching = () =>
  useNetworkStore((state) => state.isSwitching);
export const useAvailableNetworks = () =>
  useNetworkStore((state) => state.availableNetworks);
export const useIsCurrentNetworkHealthy = () =>
  useNetworkStore((state) => state.isCurrentNetworkHealthy);

// Network feature helpers
export const useNetworkFeature = (feature: keyof NetworkFeatures) =>
  useNetworkStore((state) => isFeatureAvailable(state.currentNetwork, feature));

export const useIsMimirAvailable = () => useNetworkFeature('mimir');
export const useIsEnvoiAvailable = () => useNetworkFeature('envoi');
export const useIsArc200Available = () => useNetworkFeature('arc200');
export const useIsArc72Available = () => useNetworkFeature('arc72');
export const useIsPricingAvailable = () => useNetworkFeature('pricing');
