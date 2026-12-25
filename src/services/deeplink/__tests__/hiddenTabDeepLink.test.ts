jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * A link or notification tap to a tab the active network doesn't have (Friends
 * on custom networks, for one) does not navigate there: it tells the person the
 * feature isn't available on the active network.
 */

jest.mock('@react-navigation/native', () => ({
  StackActions: { replace: jest.fn(), push: jest.fn() },
  CommonActions: { navigate: jest.fn() },
}));
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: { getInstance: () => ({}) },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: {
    getInstance: () => ({ cancelPairing: () => {} }),
  },
}));
jest.mock('@/services/notifications', () => ({
  notificationService: { setNotificationTapHandler: jest.fn() },
}));
let mockNetwork = 'algorand-mainnet';
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: { getState: () => ({ currentNetwork: mockNetwork }) },
}));
const mockState: any = {};
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => mockState },
}));

import { customConfig } from '@/__tests__/fixtures/customNetwork';
import { setCustomNetworks } from '@/services/network/config';
import { Alert } from 'react-native';
import { DeepLinkService } from '../index';

const RECEIVER = 'RECEIVERADDR';
const tap = { type: 'message', sender: 'SENDERADDR', receiver: RECEIVER };

describe('a tab the active network does not have', () => {
  let service: DeepLinkService;
  const navigate = jest.fn();

  beforeEach(() => {
    mockNetwork = 'algorand-mainnet';
    jest.useFakeTimers();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    navigate.mockReset();
    service = new DeepLinkService();
    (service as any).navigationRef = {
      isReady: () => true,
      getRootState: () => ({ routes: [{ name: 'Main' }], index: 0 }),
      navigate,
      dispatch: jest.fn(),
    };
    mockState.isInitialized = true;
    mockState.wallet = {
      activeAccountId: 'other',
      accounts: [
        { id: 'other', address: 'OTHERADDR' },
        { id: 'recv', address: RECEIVER },
      ],
    };
    mockState.setActiveAccount = jest.fn(async (id: string) => {
      mockState.wallet = { ...mockState.wallet, activeAccountId: id };
    });
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const run = async () => {
    const p = (service as any).handleNotificationNavigation(tap);
    await jest.advanceTimersByTimeAsync(200);
    await p;
  };

  it('a message tap on Algorand opens nothing and says why', async () => {
    await run();
    expect(navigate).not.toHaveBeenCalled();
    // Nor does it switch the active account for a chat it can't open.
    expect(mockState.setActiveAccount).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Not Available',
      "Messaging isn't available on Algorand.",
      expect.any(Array)
    );
  });

  it('a route to a hidden tab is refused wherever it comes from', async () => {
    mockNetwork = 'algorand-testnet';
    const delivered = await (service as any).navigateToRoute({
      screen: 'Main',
      params: { screen: 'NFTs' },
    });
    expect(delivered).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Not Available',
      "NFTs aren't available on Algorand Testnet.",
      expect.any(Array)
    );
  });

  it('refuses Friends on a custom network', async () => {
    const cfg = customConfig();
    mockNetwork = cfg.id;
    setCustomNetworks([cfg]);
    try {
      expect(
        await (service as any).navigateToRoute({
          screen: 'Main',
          params: { screen: 'Friends' },
          intoTab: { tab: 'Friends', screen: 'FriendsList' },
        })
      ).toBe(false);
      expect(navigate).not.toHaveBeenCalled();
      expect(Alert.alert).toHaveBeenCalledWith(
        'Not Available',
        "Friends aren't available on Fixture (Unverified).",
        expect.any(Array)
      );
    } finally {
      setCustomNetworks([]);
    }
  });

  it('refuses a group proposal link even when Friends is visible', async () => {
    expect(
      await (service as any).navigateToRoute({
        screen: 'Main',
        intoTab: { tab: 'Friends', screen: 'GroupProposalReview' },
      })
    ).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Not Available',
      "Messaging isn't available on Algorand.",
      expect.any(Array)
    );
  });

  it('on Voi the same tap opens the inbox, then the chat', async () => {
    mockNetwork = 'voi-mainnet';
    await run();
    expect(Alert.alert).not.toHaveBeenCalled();
    // Main has no tab state here, so each creates the Friends stack with
    // FriendsList beneath its screen.
    expect(
      navigate.mock.calls.map(([, params]) => params.params.state.routes)
    ).toEqual([
      [{ name: 'FriendsList' }, { name: 'MessagesInbox' }],
      [{ name: 'FriendsList' }, { name: 'Chat', params: expect.any(Object) }],
    ]);
  });
});
