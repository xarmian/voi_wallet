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
  allNetworks,
  getNetworkConfig,
  DEFAULT_NETWORK_ID,
  findNetworkConfig,
  getAvailableNetworks,
  getSelectableNetworks,
  isFeatureAvailable,
  isNetworkAvailable,
  onCustomNetworksChanged,
  setTestNetworksShownResolver,
} from '@/services/network/config';
import {
  customNetworkReady,
  ensureCustomNetworkTokens,
  getCustomNetworkLoadState,
  loadCustomNetworks,
  setCustomNetworkInstallTurn,
} from '@/services/network/customNetworks';
import { assertCustomNodeIdentity } from '@/services/network/nodeIdentity';
import { NetworkService } from '@/services/network';
import { AppStorage } from '@/utils/storage';
import { wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { withTimeout } from '@/utils/withTimeout';
import { errorKind, redactError } from '@/utils/logRedaction';
import { invalidateBalanceRequests, useWalletStore } from './walletStore';
import { resetClaimableSession } from './claimableStore';
import { resetStakingSession } from './stakingStore';
import { useExperimentalStore } from './experimentalStore';

// Availability follows "Show test networks" (config.ts reads it through this).
setTestNetworksShownResolver(
  () => !!useExperimentalStore?.getState?.()?.showTestNetworks
);

/** How long launch waits for the saved "Show test networks" setting. */
export const TEST_NETWORK_SETTING_WAIT_MS = 1_000;

/**
 * Resolves once the experimental settings have loaded from storage, or after
 * TEST_NETWORK_SETTING_WAIT_MS, whichever is first. Until they load, test
 * networks read as hidden (the default), so a timeout keeps them hidden.
 */
function testNetworkSettingLoaded(): Promise<void> {
  // Read defensively: a test may stand the experimental store in partially.
  const persistApi = (
    useExperimentalStore as
      | {
          persist?: {
            hasHydrated: () => boolean;
            onFinishHydration: (listener: () => void) => () => void;
          };
        }
      | undefined
  )?.persist;
  if (!persistApi || persistApi.hasHydrated()) return Promise.resolve();
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | undefined;
    const done = () => {
      clearTimeout(timer);
      unsubscribe?.();
      resolve();
    };
    const timer = setTimeout(done, TEST_NETWORK_SETTING_WAIT_MS);
    unsubscribe = persistApi.onFinishHydration(done);
  });
}

/** How long launch waits for the saved custom networks to load. */
export const CUSTOM_NETWORKS_LOAD_WAIT_MS = 2_000;

/**
 * Resolves once the saved custom networks have loaded, or after
 * CUSTOM_NETWORKS_LOAD_WAIT_MS. Never rejects. A load that finishes later
 * still installs them, on its switch turn, unless a save came first; launch
 * has already chosen the default by then.
 */
function customNetworksLoaded(): Promise<void> {
  return withTimeout(
    loadCustomNetworks(),
    CUSTOM_NETWORKS_LOAD_WAIT_MS,
    () => new Error('custom networks load timed out')
  ).catch((error) => {
    console.warn(
      '[NetworkStore] custom networks not loaded:',
      errorKind(error)
    );
  });
}

const DEFAULT_STATUS: NetworkStatus = {
  isConnected: false,
  lastSync: 0,
  algodHeight: 0,
  indexerHealth: false,
  mimirHealth: undefined,
  envoiHealth: undefined,
};

function networksRecord(): Record<NetworkId, NetworkConfiguration> {
  return Object.fromEntries(allNetworks().map((cfg) => [cfg.id, cfg]));
}

interface NetworkStoreState extends NetworkState {
  /**
   * What the network switcher lists: the available built-ins, then custom
   * networks. availableNetworks stays built-in only.
   */
  selectableNetworks: NetworkId[];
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
  /**
   * Switch to the saved network, on a switch turn, when launch would use it
   * and it is not the current one (a restore wrote it while the app ran).
   * Never rejects: a failure is logged and the store stays where it was.
   */
  applySavedNetwork: () => Promise<void>;

  // Computed properties
  currentNetworkConfig: NetworkConfiguration;
  isCurrentNetworkHealthy: boolean;
}

/**
 * Whether a saved network id is one the person can use now: an unknown id (a
 * deleted custom network, or one not loaded in time), a test network while
 * they are hidden, or a custom network whose token can't be read is not.
 */
function savedNetworkUsable(
  savedNetworkId: NetworkId | null | undefined
): savedNetworkId is NetworkId {
  return (
    !!savedNetworkId &&
    isNetworkAvailable(savedNetworkId) &&
    customNetworkReady(savedNetworkId)
  );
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
 * when the store was already on `networkId` or a wipe started during the
 * switch (nothing saved or published). After a wipe, a custom network is
 * refused until the restart.
 */
async function switchUnderTurn(
  networkId: NetworkId,
  get: () => NetworkStoreState,
  set: (partial: Partial<NetworkStoreState>) => void
): Promise<boolean> {
  // The wipe's own reset of the saved network runs off this queue (on it, it
  // would deadlock with a save waiting out the wipe), so a switch checks the
  // epoch instead.
  const epoch = wipeEpoch();
  const state = get();

  if (state.currentNetwork === networkId) {
    return false; // Already on this network
  }

  if (!isNetworkAvailable(networkId)) {
    throw new Error(`Network ${networkId} is not available`);
  }

  const target = getNetworkConfig(networkId);
  if (target.kind === 'custom' && getCustomNetworkLoadState() === 'wiped') {
    throw new NetworkError(
      'Restart the app to use custom networks.',
      networkId
    );
  }

  set({ isSwitching: true });

  try {
    // A custom network's nodes must answer as its chain before anything
    // changes: a failure leaves the wallet where it was, with nothing saved.
    if (target.kind === 'custom') {
      await ensureCustomNetworkTokens(networkId);
      await assertCustomNodeIdentity(target);
    }

    // A wipe started during the check: its reset of the saved network
    // stands, and the wallet stays where it was.
    if (wipedSince(epoch)) {
      set({ isSwitching: false });
      return false;
    }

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
    // The claimable approvals and staking data were read on the old network.
    resetClaimableSession();
    resetStakingSession();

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

/**
 * Run `fn` on its turn of the switch queue, so it can't interleave with a
 * network switch (custom network edits and deletes use it).
 */
export async function withSwitchTurn<T>(fn: () => Promise<T>): Promise<T> {
  const turn = switchQueueTail;
  let finishTurn!: () => void;
  switchQueueTail = new Promise<void>((resolve) => {
    finishTurn = resolve;
  });
  try {
    await turn;
    return await fn();
  } finally {
    finishTurn();
  }
}

// A custom networks load installs on its turn too.
setCustomNetworkInstallTurn(withSwitchTurn);

/** Run one switch on its turn of the queue; true when it switched. */
function queueSwitch(
  networkId: NetworkId,
  get: () => NetworkStoreState,
  set: (partial: Partial<NetworkStoreState>) => void
): Promise<boolean> {
  return withSwitchTurn(() => switchUnderTurn(networkId, get, set));
}

export const useNetworkStore = create<NetworkStoreState>()(
  subscribeWithSelector((set, get) => ({
    // Initial state
    currentNetwork: DEFAULT_NETWORK_ID,
    // What the person can use; networks and status cover every network,
    // custom ones included.
    availableNetworks: getAvailableNetworks(),
    selectableNetworks: getSelectableNetworks(),
    networks: networksRecord(),
    status: Object.fromEntries(
      allNetworks().map((cfg) => [cfg.id, { ...DEFAULT_STATUS }])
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
        // The saved network, read once "Show test networks" has loaded (or
        // its short wait ran out), so a saved test network is judged by it.
        const [savedNetworkId] = await Promise.all([
          AppStorage.getSelectedNetwork(),
          testNetworkSettingLoaded(),
          customNetworksLoaded(),
        ]);

        let networkToUse = DEFAULT_NETWORK_ID;

        // Use the saved network if the person can use it now; one they can't
        // falls back to the default, unsaved, so the next launch tries again.
        if (savedNetworkUsable(savedNetworkId)) {
          networkToUse = savedNetworkId;
        }

        if (get().currentNetwork !== networkToUse) invalidateBalanceRequests();

        set({ currentNetwork: networkToUse });

        // Health checks stay off the cold-boot critical path. Selecting the
        // stored id is sufficient for all subsequent getInstance() callers.
        void get().refreshNetworkStatus(networkToUse);

        // A saved custom network is used at once and its nodes checked in
        // the background, off the cold-boot path. Signing still goes through
        // the genesis guard on the node's params meanwhile.
        if (findNetworkConfig(networkToUse)?.kind === 'custom') {
          void import('@/services/network/customNetworkActions')
            .then(({ verifyCustomNetworkAtLaunch }) =>
              verifyCustomNetworkAtLaunch(networkToUse)
            )
            .catch((error) => {
              console.warn(
                '[NetworkStore] launch check failed:',
                errorKind(error)
              );
            });
        }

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

    async applySavedNetwork() {
      try {
        // Read on the turn, so a switch or custom network edit queued before
        // it has finished, and launch's rules judge the id it left saved.
        const switchedTo = await withSwitchTurn(async () => {
          const savedNetworkId = await AppStorage.getSelectedNetwork();
          if (
            !savedNetworkUsable(savedNetworkId) ||
            savedNetworkId === get().currentNetwork
          ) {
            return null;
          }
          return (await switchUnderTurn(savedNetworkId, get, set))
            ? savedNetworkId
            : null;
        });
        // Off the turn, as switchNetworkTurn does.
        if (switchedTo) void get().refreshNetworkStatus(switchedTo);
      } catch (error) {
        console.warn(
          '[NetworkStore] saved network not applied:',
          errorKind(error)
        );
      }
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
          redactError(error)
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

// The available list follows "Show test networks".
if (typeof useExperimentalStore?.subscribe === 'function') {
  useExperimentalStore.subscribe((state, previous) => {
    if (state.showTestNetworks !== previous?.showTestNetworks)
      useNetworkStore.setState({
        availableNetworks: getAvailableNetworks(),
        selectableNetworks: getSelectableNetworks(),
      });
  });
}

// Custom networks added, edited or deleted: the lists and configs follow, and
// a new network gets a fresh status.
onCustomNetworksChanged(() => {
  useNetworkStore.setState((state) => {
    const networks = networksRecord();
    const status = Object.fromEntries(
      Object.keys(networks).map((id) => [
        id,
        state.status[id] ?? { ...DEFAULT_STATUS },
      ])
    ) as Record<NetworkId, NetworkStatus>;
    return {
      selectableNetworks: getSelectableNetworks(),
      networks,
      status,
    };
  });
});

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
export const useSelectableNetworks = () =>
  useNetworkStore((state) => state.selectableNetworks);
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
