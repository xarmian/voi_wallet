jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * An ARC-0090 link for a network that isn't active opens its screen with the
 * link's network; that screen offers switch-or-reject. The service itself
 * never switches and never shows a separate switch dialog. A link for a
 * network the wallet doesn't know is refused as unsupported.
 */

import { Alert } from 'react-native';
import type { NavigationContainerRef } from '@react-navigation/native';

jest.mock('@react-navigation/native', () => ({
  CommonActions: jest.requireActual('@react-navigation/native').CommonActions,
  StackActions: {
    replace: (name: string, params?: object) => ({
      type: 'REPLACE',
      payload: { name, params },
    }),
    push: (name: string, params?: object) => ({
      type: 'PUSH',
      payload: { name, params },
    }),
  },
}));
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: { getInstance: () => ({ pair: jest.fn() }) },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: {
    getInstance: () => ({ cancelPairing: () => {} }),
  },
}));
jest.mock('@/services/notifications', () => ({
  notificationService: { setNotificationTapHandler: jest.fn() },
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({
      wallet: { activeAccountId: 'a1' },
      setActiveAccount: jest.fn(),
    }),
  },
}));
const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';
let mockCurrentNetwork = VOI;
const mockSwitchNetwork = jest.fn(async () => {});
const mockSwitchNetworkTurn = jest.fn(async () => {});
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: {
    getState: () => ({
      currentNetwork: mockCurrentNetwork,
      switchNetwork: mockSwitchNetwork,
      switchNetworkTurn: mockSwitchNetworkTurn,
    }),
  },
}));

import { DeepLinkService } from '../index';
import { chainIdFor, setCustomNetworks } from '@/services/network/config';
import { customConfig } from '@/__tests__/fixtures/customNetwork';

const PAYEE = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

const makeNavRef = () => {
  const ref = {
    isReady: jest.fn(() => true),
    navigate: jest.fn(),
    dispatch: jest.fn(),
    getCurrentRoute: jest.fn(),
    getRootState: () => ({ index: 0, routes: [{ key: 'main', name: 'Main' }] }),
    addListener: jest.fn(() => () => {}),
  };
  return ref;
};

describe('ARC-0090 links follow the active network', () => {
  let service: DeepLinkService;
  let nav: ReturnType<typeof makeNavRef>;
  let alert: jest.SpyInstance;

  beforeEach(() => {
    mockCurrentNetwork = VOI;
    mockSwitchNetwork.mockClear();
    mockSwitchNetworkTurn.mockClear();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    service = new DeepLinkService();
    nav = makeNavRef();
    service.setNavigationRef(nav as unknown as NavigationContainerRef<any>);
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => {
    service.cleanup();
    jest.restoreAllMocks();
  });

  /** The params of the one screen the link opened, by screen name. */
  const openedScreen = () => {
    const dispatched = nav.dispatch.mock.calls
      .map(([action]) => action)
      .filter((action) => ['REPLACE', 'PUSH'].includes(action?.type));
    if (dispatched.length > 0) {
      expect(dispatched).toHaveLength(1);
      expect(nav.navigate).not.toHaveBeenCalled();
      return dispatched[0].payload as { name: string; params: any };
    }
    expect(nav.navigate).toHaveBeenCalledTimes(1);
    // Main has no tab state here: the link creates the Home stack with
    // HomeMain beneath its screen.
    const [, params] = nav.navigate.mock.calls[0];
    const [root, opened] = params.params.state.routes;
    expect(root).toEqual({ name: 'HomeMain' });
    return opened as { name: string; params: any };
  };

  it.each([
    ['payment', 'Send', `algorand://${PAYEE}?amount=1`],
    ['key registration', 'KeyregConfirm', `algorand://${PAYEE}?type=keyreg`],
    [
      'application call',
      'AppCallConfirm',
      `algorand://${PAYEE}?type=appl&app=123`,
    ],
    ['application query', 'AppInfoModal', 'algorand://app/123'],
  ])(
    'an Algorand %s opened on Voi opens %s with the link network and no switch dialog',
    async (_name, screen, url) => {
      expect(await service.testDeepLink(url)).toBe(true);
      await flush();
      expect(alert).not.toHaveBeenCalled();
      expect(mockSwitchNetwork).not.toHaveBeenCalled();
      expect(mockSwitchNetworkTurn).not.toHaveBeenCalled();
      const opened = openedScreen();
      expect(opened.name).toBe(screen);
      expect(opened.params.networkId).toBe(ALGO);
    }
  );

  it('clears a previous network choice when reopening Send for a payment', async () => {
    expect(await service.testDeepLink(`algorand://${PAYEE}?amount=1`)).toBe(
      true
    );
    await flush();
    const opened = openedScreen();
    expect(opened.name).toBe('Send');
    expect(opened.params).toHaveProperty('requestNetworkId', undefined);
    expect(opened.params.paymentRequest).toBe(true);
  });

  it('marks a legacy voi://send link as a payment request', async () => {
    expect(await service.testDeepLink(`voi://send?to=${PAYEE}&amount=1`)).toBe(
      true
    );
    await flush();
    const opened = openedScreen();
    expect(opened.name).toBe('Send');
    expect(opened.params.paymentRequest).toBe(true);
    expect(opened.params).toHaveProperty('requestNetworkId', undefined);
  });

  it('a link for the active network opens its screen with that network', async () => {
    mockCurrentNetwork = ALGO;
    expect(await service.testDeepLink(`algorand://${PAYEE}?type=keyreg`)).toBe(
      true
    );
    await flush();
    expect(alert).not.toHaveBeenCalled();
    const opened = openedScreen();
    expect(opened.name).toBe('KeyregConfirm');
    expect(opened.params.networkId).toBe(ALGO);
  });

  it('a voi:// send names Voi, whatever network is active', async () => {
    mockCurrentNetwork = ALGO;
    expect(await service.testDeepLink(`voi://send?to=${PAYEE}&amount=5`)).toBe(
      true
    );
    await flush();
    expect(alert).not.toHaveBeenCalled();
    const opened = openedScreen();
    expect(opened.name).toBe('Send');
    expect(opened.params.networkId).toBe(VOI);
  });

  it('a link for a network the wallet does not know is refused as unsupported', async () => {
    const handled = service.testDeepLink(
      `algorand://gh:unknown/${PAYEE}?type=keyreg`
    );
    await flush();
    expect(alert).toHaveBeenCalledWith(
      'Unsupported Network',
      "This link is for a network this wallet doesn't support.",
      expect.any(Array)
    );
    alert.mock.calls[0][2][0].onPress();
    expect(await handled).toBe(false);
    expect(nav.navigate).not.toHaveBeenCalled();
    expect(nav.dispatch).not.toHaveBeenCalled();
    expect(mockSwitchNetwork).not.toHaveBeenCalled();
  });
  describe('a custom network', () => {
    const custom = customConfig();
    beforeEach(() => setCustomNetworks([custom]));
    afterEach(() => setCustomNetworks([]));

    it('a link naming its genesis is refused as unsupported', async () => {
      const handled = service.testDeepLink(
        `algorand://gh:${chainIdFor(custom).split(':')[1]}/${PAYEE}?type=keyreg`
      );
      await flush();
      expect(alert).toHaveBeenCalledWith(
        'Unsupported Network',
        "This link is for a network this wallet doesn't support.",
        expect.any(Array)
      );
      alert.mock.calls[0][2][0].onPress();
      expect(await handled).toBe(false);
      expect(nav.navigate).not.toHaveBeenCalled();
      expect(mockSwitchNetwork).not.toHaveBeenCalled();
      expect(mockSwitchNetworkTurn).not.toHaveBeenCalled();
    });

    it('while it is active, a link to the NFTs tab is refused without throwing', async () => {
      mockCurrentNetwork = custom.id;
      const delivered = await (
        service as unknown as {
          navigateToRoute: (route: object) => Promise<boolean>;
        }
      ).navigateToRoute({ screen: 'Main', params: { screen: 'NFTs' } });
      expect(delivered).toBe(false);
      expect(nav.navigate).not.toHaveBeenCalled();
      expect(alert).toHaveBeenCalledWith(
        'Not Available',
        "NFTs aren't available on Fixture (Unverified).",
        expect.any(Array)
      );
    });
  });
});
