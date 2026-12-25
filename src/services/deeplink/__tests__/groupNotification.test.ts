import algosdk from 'algosdk';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import { updateAccountGroups } from '@/services/messaging/groups/storage';
import { wipeEpoch, runWipeResets } from '@/services/wipe/gate';
import { DeepLinkService } from '..';

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
}));
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: { getInstance: () => ({}) },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: { getInstance: jest.fn() },
}));
jest.mock('@/services/notifications', () => ({
  notificationService: { setNotificationTapHandler: jest.fn() },
}));
let mockNetwork = 'voi-mainnet';
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: { getState: () => ({ currentNetwork: mockNetwork }) },
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => mockState },
}));

const address = (n: number) =>
  algosdk.encodeAddress(new Uint8Array(32).fill(n));
const group = address(4);
const accounts = [1, 2, 3].map((n) => ({ id: String(n), address: address(n) }));
const wallet = () => ({ accounts: [...accounts], activeAccountId: '3' });
const mockState = {
  isInitialized: true,
  initialize: jest.fn(async () => {}),
  wallet: wallet(),
  setActiveAccount: jest.fn(async (id: string) => {
    mockState.wallet.activeAccountId = id;
  }),
};
const navigate = jest.fn();
let service: DeepLinkService;
const tap = (receiver?: string) =>
  (service as any).handleNotificationTap(
    {
      type: 'group',
      eventType: 'group_activity',
      receiver,
      sender: address(5),
    },
    wipeEpoch()
  );
const join = (id: number) =>
  updateAccountGroups(address(id), (data) => {
    data.groups[group] = {
      state: 'joined',
      creator: address(1),
      createRound: 1,
      muted: true,
      hidden: true,
    };
  });
const routes = () => navigate.mock.calls.map(([route]) => route.intoTab);
const inbox = { tab: 'Friends', screen: 'MessagesInbox' };
const thread = {
  tab: 'Friends',
  screen: 'GroupChat',
  params: { groupAddress: group },
};

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.useFakeTimers();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockNetwork = 'voi-mainnet';
  mockState.wallet = wallet();
  mockState.isInitialized = true;
  service = new DeepLinkService();
  service.setUnlockState(true);
  (service as any).navigateToRoute = navigate;
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it.each([
  { joined: [1, 3], target: '3' },
  { joined: [2], target: '2' },
  { joined: [2, 1], target: '1' },
])(
  'uses the active member or wallet order for $joined even when hidden and muted',
  async ({ joined, target }) => {
    for (const id of joined) await join(id);
    await tap(group);
    if (target === '3')
      expect(mockState.setActiveAccount).not.toHaveBeenCalled();
    else expect(mockState.setActiveAccount).toHaveBeenCalledWith(target);
    expect(mockState.wallet.activeAccountId).toBe(target);
    jest.advanceTimersByTime(99);
    expect(routes()).toEqual([inbox]);
    jest.advanceTimersByTime(1);
    expect(routes()).toEqual([inbox, thread]);
    expect(JSON.stringify(jest.mocked(console.log).mock.calls)).not.toContain(
      group.slice(0, 6)
    );
  }
);

it('waits for hydration and switches to the invited account for the inbox alone', async () => {
  mockState.isInitialized = false;
  mockState.wallet.accounts = [];
  mockState.initialize.mockImplementationOnce(async () => {
    mockState.wallet = wallet();
    mockState.isInitialized = true;
  });
  await tap(address(2));
  jest.advanceTimersByTime(200);
  expect(mockState.initialize).toHaveBeenCalledTimes(1);
  expect(mockState.setActiveAccount).toHaveBeenCalledWith('2');
  expect(routes()).toEqual([inbox]);
});

it.each(['invite', 'missing', 'invalid', 'corrupt', 'failed switch'])(
  'opens only the active inbox for %s',
  async (reason) => {
    const invalid = 'A'.repeat(58);
    mockState.wallet.accounts.push({ id: 'bad', address: invalid });
    if (reason === 'invite') {
      await updateAccountGroups(address(1), (data) => {
        data.groups[group] = {
          state: 'invited',
          creator: address(2),
          createRound: 1,
        };
      });
    } else await join(1);
    if (reason === 'corrupt')
      await AsyncStorage.setItem('@messages/groups/account/' + address(2), '{');
    if (reason === 'failed switch')
      mockState.setActiveAccount.mockRejectedValueOnce(Error('failed'));
    await tap(
      reason === 'missing' ? undefined : reason === 'invalid' ? invalid : group
    );
    jest.advanceTimersByTime(200);
    expect(mockState.setActiveAccount).toHaveBeenCalledTimes(
      reason === 'failed switch' ? 1 : 0
    );
    expect(mockState.wallet.activeAccountId).toBe('3');
    expect(routes()).toEqual([inbox]);
  }
);

it.each(['an account change', 'a wipe'])(
  'drops the thread after %s during the delay',
  async (reason) => {
    await join(3);
    await tap(group);
    if (reason === 'a wipe') runWipeResets();
    else mockState.wallet.activeAccountId = '2';
    jest.advanceTimersByTime(200);
    expect(routes()).toEqual([inbox]);
  }
);

it('holds the tap until unlock', async () => {
  await join(2);
  service.setUnlockState(false);
  await tap(group);
  expect(mockState.setActiveAccount).not.toHaveBeenCalled();
  expect(routes()).toEqual([]);
  service.setUnlockState(true);
  await jest.advanceTimersByTimeAsync(200);
  expect(mockState.wallet.activeAccountId).toBe('2');
  expect(routes()).toEqual([inbox, thread]);
});

it('refuses the tap before switching on a network without messaging', async () => {
  mockNetwork = 'algorand-mainnet';
  await join(2);
  await tap(group);
  jest.advanceTimersByTime(200);
  expect(Alert.alert).toHaveBeenCalled();
  expect(mockState.setActiveAccount).not.toHaveBeenCalled();
  expect(routes()).toEqual([]);
});
