/**
 * A network switch the person chooses (the pill's sheet, Settings > Network)
 * puts every tab stack back at its root: the current tab stays if the new
 * network still shows it, otherwise Home; screens pushed over the tabs are
 * dropped. A switch made inside a flow (ensureActiveNetwork, from a route gate
 * or a WalletConnect review) leaves navigation alone, so the screen that asked
 * for it renders on the new network.
 */
import { customConfig } from '@/__tests__/fixtures/customNetwork';
import { setCustomNetworks } from '@/services/network/config';
import { NetworkId } from '@/types/network';

const mockOrder: string[] = [];
let mockActive: NetworkId = NetworkId.VOI_MAINNET;
const mockSwitchNetworkTurn = jest.fn(async (id: NetworkId) => {
  mockOrder.push(`switch:${id}`);
  mockActive = id;
});
const mockRefreshAllBalances = jest.fn(async () => {
  mockOrder.push('refresh');
});
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: {
    getState: () => ({ switchNetworkTurn: mockSwitchNetworkTurn }),
  },
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({ refreshAllBalances: mockRefreshAllBalances }),
  },
}));

import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import { ensureActiveNetwork } from '@/services/network/ensureActiveNetwork';
import { switchNetworkByPerson } from '@/services/network/switchByPerson';
import {
  setRootNavigation,
  tabRootsAfterSwitch,
  type NavState,
} from '../networkSwitchNavigation';

const ALL_TABS = ['Home', 'Friends', 'Discover', 'NFTs', 'Settings'];
const CUSTOM_TABS = ['Home', 'Discover', 'Settings'];

const stack = (key: string, names: string[]): NavState => ({
  key,
  type: 'stack',
  stale: false,
  index: names.length - 1,
  routeNames: names,
  routes: names.map((name) => ({ key: `${name}-${key}`, name })),
});

/** The root stack: Main (the tabs, with `current` focused) plus `over`. */
function rootState(current: string, over: string[] = []): NavState {
  const tabRoutes = [
    {
      key: 'Home-t',
      name: 'Home',
      state: stack('home', ['HomeMain', 'AssetDetail', 'Send']),
    },
    {
      key: 'Friends-t',
      name: 'Friends',
      state: stack('friends', ['FriendsList', 'Chat']),
    },
    { key: 'Discover-t', name: 'Discover' },
    {
      key: 'NFTs-t',
      name: 'NFTs',
      state: stack('nfts', ['NFTMain', 'NFTDetail']),
    },
    {
      key: 'Settings-t',
      name: 'Settings',
      state: stack('settings', ['SettingsMain', 'NetworkSettings']),
    },
  ];
  return {
    key: 'root',
    type: 'stack',
    stale: false,
    index: over.length,
    routeNames: ['Main', 'QRScanner', 'WalletConnectSessionProposal'],
    routes: [
      {
        key: 'Main-r',
        name: 'Main',
        state: {
          key: 'tabs',
          type: 'tab',
          stale: false,
          index: tabRoutes.findIndex((r) => r.name === current),
          routeNames: ALL_TABS,
          routes: tabRoutes,
        },
      },
      ...over.map((name) => ({ key: `${name}-r`, name })),
    ],
  };
}

const tabsOf = (state: NavState | null) => state!.routes[0].state!;
const focusedTab = (state: NavState | null) => {
  const tabs = tabsOf(state);
  return tabs.routes[tabs.index ?? 0].name;
};

describe('tabRootsAfterSwitch', () => {
  it('keeps the current tab when it is still shown, at its root', () => {
    const next = tabRootsAfterSwitch(rootState('Settings'), CUSTOM_TABS);
    expect(focusedTab(next)).toBe('Settings');
    const settings = tabsOf(next).routes.find((r) => r.name === 'Settings')!;
    expect(settings.key).toBe('Settings-t');
    expect(settings.state!.routes.map((r) => r.name)).toEqual(['SettingsMain']);
    expect(settings.state!.index).toBe(0);
  });

  it('goes to Home when the current tab is hidden on the new network', () => {
    const next = tabRootsAfterSwitch(rootState('Friends'), CUSTOM_TABS);
    expect(focusedTab(next)).toBe('Home');
    expect(tabsOf(next).routes.map((r) => r.name)).toEqual(CUSTOM_TABS);
  });

  it('takes every tab stack back to its root', () => {
    const next = tabRootsAfterSwitch(rootState('Home'), ALL_TABS);
    for (const route of tabsOf(next).routes) {
      if (!route.state) continue;
      expect(route.state.routes).toHaveLength(1);
      expect(route.state.index).toBe(0);
    }
    const home = tabsOf(next).routes.find((r) => r.name === 'Home')!;
    expect(home.state!.routes[0]).toEqual({
      key: 'HomeMain-home',
      name: 'HomeMain',
    });
  });

  it('drops the screens pushed over the tabs', () => {
    const next = tabRootsAfterSwitch(
      rootState('Home', ['QRScanner', 'WalletConnectSessionProposal']),
      ALL_TABS
    );
    expect(next!.routes.map((r) => r.name)).toEqual(['Main']);
    expect(next!.index).toBe(0);
  });

  it('drops the nested screen the FAB left on the Main and Home routes', () => {
    // FAB > Swap, then Back: the Home stack is at HomeMain, but the params
    // that opened Swap stay on both navigator routes.
    const fabParams = {
      screen: 'Swap',
      params: { accountId: 'a' },
      initial: false,
    };
    const state = rootState('Home');
    const main = state.routes[0];
    main.params = { screen: 'Home', params: fabParams };
    const home = main.state!.routes[0];
    home.params = fabParams;
    home.state = stack('home', ['HomeMain']);
    const settings = main.state!.routes[4];
    settings.params = { screen: 'NetworkSettings', keep: 1 };

    const next = tabRootsAfterSwitch(state, CUSTOM_TABS)!;

    expect(next.routes[0]).not.toHaveProperty('params');
    const nextHome = tabsOf(next).routes.find((r) => r.name === 'Home')!;
    expect(nextHome).not.toHaveProperty('params');
    expect(nextHome.key).toBe('Home-t');
    expect(nextHome.state!.routes.map((r) => r.name)).toEqual(['HomeMain']);
    const nextSettings = tabsOf(next).routes.find(
      (r) => r.name === 'Settings'
    )!;
    expect(nextSettings.params).toEqual({ keep: 1 });
  });

  it('leaves a navigator with no tabs alone', () => {
    const onboarding: NavState = stack('root', ['Onboarding', 'CreateWallet']);
    expect(tabRootsAfterSwitch(onboarding, ALL_TABS)).toBeNull();
  });
});

describe('who resets navigation', () => {
  const resetRoot = jest.fn((_state: NavState) => {
    mockOrder.push('reset');
  });
  const ref = {
    current: {
      isReady: () => true,
      getRootState: () => rootState('Friends', ['QRScanner']),
      resetRoot,
    },
  };

  beforeEach(() => {
    mockOrder.length = 0;
    mockActive = NetworkId.VOI_MAINNET;
    setActiveNetworkResolver(() => mockActive);
    setRootNavigation(ref);
    resetRoot.mockClear();
    mockSwitchNetworkTurn.mockClear();
    mockRefreshAllBalances.mockClear();
  });

  it('a person-chosen switch resets after the switch commits', async () => {
    await switchNetworkByPerson(NetworkId.ALGORAND_MAINNET);
    expect(mockOrder.slice(0, 2)).toEqual([
      `switch:${NetworkId.ALGORAND_MAINNET}`,
      'reset',
    ]);
    expect(resetRoot).toHaveBeenCalledTimes(1);
    const state = resetRoot.mock.calls[0][0];
    expect(state.routes.map((r) => r.name)).toEqual(['Main']);
    expect(focusedTab(state)).toBe('Friends');
    expect(
      tabsOf(state)
        .routes.find((r) => r.name === 'Friends')
        ?.state?.routes.map((r) => r.name)
    ).toEqual(['FriendsList']);
    expect(mockRefreshAllBalances).toHaveBeenCalledTimes(1);
    expect(mockRefreshAllBalances).toHaveBeenCalledWith({ force: true });
  });

  it('returns to Home when a custom network hides Friends', async () => {
    const cfg = customConfig();
    setCustomNetworks([cfg]);
    try {
      await switchNetworkByPerson(cfg.id);
      expect(focusedTab(resetRoot.mock.calls[0][0])).toBe('Home');
    } finally {
      setCustomNetworks([]);
    }
  });

  it('a failed switch does not reset', async () => {
    mockSwitchNetworkTurn.mockRejectedValueOnce(new Error('node down'));
    await expect(
      switchNetworkByPerson(NetworkId.ALGORAND_MAINNET)
    ).rejects.toThrow('node down');
    expect(resetRoot).not.toHaveBeenCalled();
    expect(mockRefreshAllBalances).not.toHaveBeenCalled();
  });

  it('choosing the active network changes nothing', async () => {
    await switchNetworkByPerson(NetworkId.VOI_MAINNET);
    expect(mockSwitchNetworkTurn).not.toHaveBeenCalled();
    expect(resetRoot).not.toHaveBeenCalled();
  });

  it('an in-flow switch never resets', async () => {
    await ensureActiveNetwork(NetworkId.ALGORAND_MAINNET);
    expect(mockSwitchNetworkTurn).toHaveBeenCalledWith(
      NetworkId.ALGORAND_MAINNET
    );
    expect(mockActive).toBe(NetworkId.ALGORAND_MAINNET);
    expect(resetRoot).not.toHaveBeenCalled();
  });
});
