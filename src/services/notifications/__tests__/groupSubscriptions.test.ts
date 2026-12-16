import algosdk from 'algosdk';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { initializeServices } from '@/navigation/serviceBootstrap';
import {
  updateMembership,
  updateAccountGroups,
} from '@/services/messaging/groups/storage';
import { useWalletStore } from '@/store/walletStore';
import { AccountType } from '@/types/wallet';
import { runWipeResets } from '@/services/wipe/gate';
import { notificationService } from '..';
import { refreshGroupSubscriptions as refresh } from '../groupSubscriptions';
import {
  invalidateAccountSubscribePasses,
  takeAccountSubscribeToken,
} from '../subscribePass';

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
}));
jest.mock('expo-notifications', () => ({
  clearLastNotificationResponse: jest.fn(),
  dismissAllNotificationsAsync: jest.fn(),
  setBadgeCountAsync: jest.fn(),
}));
jest.mock('@/services/supabase', () => ({
  getSupabaseClient: () => ({ schema: () => ({ from: () => mockTable }) }),
  isSupabaseConfigured: () => true,
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWalletConfirmed: () => mockConfirmed(),
    getCurrentWallet: async () => mockWallet,
    deleteAccount: async (id: string) => {
      mockWallet.accounts = mockWallet.accounts.filter((a) => a.id !== id);
    },
  },
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({ getCurrentNetworkId: () => 'voi-mainnet' }),
  },
}));
jest.mock('@/services/realtime', () => ({
  realtimeService: { removeAddress: jest.fn() },
}));
jest.mock('@/services/wallet/ownKeyCustody', () => ({
  probeOwnKey: async () => 'present',
}));
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: { getState: () => ({ initialize: jest.fn() }) },
  getAppModeEarly: async () => mockMode,
}));
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: {
    getInstance: () => ({ initialize: jest.fn(), on: jest.fn() }),
  },
}));
jest.mock('@/services/deeplink', () => ({
  DeepLinkService: {
    getInstance: () => ({ initialize: jest.fn(), cleanup: jest.fn() }),
  },
}));
jest.mock('@/services/deeplink/extensionHandler', () => ({
  extensionDeepLinkHandler: { cleanup: jest.fn() },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: { initializeIfPersistedDevices: jest.fn() },
}));
jest.mock('@/services/walletconnect/legacyQueueMigration', () => ({
  settleLegacyQueue: jest.fn(),
}));

const [a, b, c, group, second, stale] = [1, 2, 3, 4, 5, 6].map((n) =>
  algosdk.encodeAddress(new Uint8Array(32).fill(n))
);
const mockWallet = { accounts: [] as { id: string; address: string }[] };
const mockConfirmed = jest.fn(async () => mockWallet);
let mockMode = 'user';
const device = notificationService as unknown as { deviceId: string | null };
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const join = (account: string, address = group, muted = false) =>
  updateAccountGroups(account, (data) => {
    data.groups[address] = {
      creator: a,
      createRound: 1,
      state: 'joined',
      muted: muted || undefined,
      member: true,
    };
  });
type Row = { account_address: string; notify_messages: boolean };
const rows = new Map<string, Row>();
const seed = (address: string, on = true) =>
  rows.set(address, { account_address: address, notify_messages: on });
const readOwn = jest.fn(async (address: string) => ({
  data: rows.get(address),
  error: null as unknown,
}));
const remove = jest.fn(async (addresses: string[]) => {
  for (const address of addresses) rows.delete(address);
  return { error: null };
});
const mockTable = {
  select: jest.fn((columns: string) => ({
    eq: () =>
      columns === '*'
        ? {
            eq: (_: string, address: string) => ({
              maybeSingle: () => readOwn(address),
            }),
          }
        : {
            data: [...rows.values()],
            error: null,
            in: (_: string, addresses: string[]) => ({
              data: addresses.flatMap((address) => rows.get(address) ?? []),
              error: null,
            }),
          },
  })),
  delete: () => ({
    eq: () => ({
      in: (_: string, addresses: string[]) => remove(addresses),
      eq: (_: string, address: string) => remove([address]),
      then: (done: (result: unknown) => void) => {
        rows.clear();
        done({ error: null });
      },
    }),
  }),
  upsert: jest.fn(
    async (batch: Row[], options: { ignoreDuplicates: boolean }) => {
      for (const row of batch)
        if (!options.ignoreDuplicates || !rows.has(row.account_address))
          rows.set(row.account_address, row);
      return { error: null };
    }
  ),
};

const resetMocks = [
  readOwn,
  remove,
  mockConfirmed,
  mockTable.select,
  mockTable.upsert,
  AsyncStorage.getItem,
].map((fn) => {
  const mock = fn as jest.Mock;
  const original = mock.getMockImplementation()!;
  return () => mock.mockReset().mockImplementation(original);
});
beforeEach(async () => {
  resetMocks.forEach((reset) => reset());
  await AsyncStorage.clear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  device.deviceId = 'phone';
  mockMode = 'user';
  mockWallet.accounts = [a, b, c].map((address, i) => ({
    id: String(i),
    address,
  }));
  rows.clear();
  seed(a);
  seed(b);
  seed(stale);
  await join(a);
});
afterEach(async () => {
  await flush();
  jest.restoreAllMocks();
});

it('keeps a joined group subscribed at startup without a member flag or group file', async () => {
  await AsyncStorage.setItem(
    '@messages/groups/account/' + a,
    JSON.stringify({
      v: 1,
      discovered: true,
      invites: { id: null, round: null },
      groups: { [group]: { creator: a, createRound: 1, state: 'joined' } },
    })
  );
  seed(group);
  await refresh();
  expect(rows.has(group)).toBe(true);
  expect(remove).toHaveBeenCalledWith([stale]);
});

it('inserts only missing group rows in one messages-only batch and preserves wallet rows', async () => {
  await join(a, second);
  await join(b);
  seed(second, false);
  await refresh();
  expect(rows.get(group)).toMatchObject({
    device_id: 'phone',
    account_address: group,
    notify_messages: true,
    notify_voi_payments: false,
    notify_proposer_payouts: false,
    notify_arc200_transfers: false,
    notify_arc72_transfers: false,
    notify_outgoing_confirmations: false,
    notify_price_alerts: false,
  });
  expect(mockTable.upsert).toHaveBeenCalledTimes(1);
  expect(mockTable.upsert).toHaveBeenCalledWith(expect.any(Array), {
    onConflict: 'device_id,account_address',
    ignoreDuplicates: true,
  });
  expect(rows.get(second)?.notify_messages).toBe(false);
  expect(remove).toHaveBeenCalledWith([stale]);
  expect(readOwn.mock.calls).toEqual([[a], [b]]);
});

it.each(['mute', 'Messages off', 'no row'])(
  'keeps a shared subscription with %s for one member and drops it for both',
  async (reason) => {
    await join(b);
    seed(group);
    const turnOff = async (member: string) => {
      if (reason === 'mute') await join(member, group, true);
      else if (reason === 'no row') rows.delete(member);
      else seed(member, false);
    };
    await turnOff(a);
    await refresh();
    expect(rows.has(group)).toBe(true);
    expect(remove).toHaveBeenCalledWith([stale]);
    await turnOff(b);
    await refresh();
    expect(rows.has(group)).toBe(false);
    expect(readOwn).toHaveBeenCalledTimes(reason === 'mute' ? 1 : 4);
  }
);

it.each([
  'wallet',
  'malformed JSON',
  'invalid record',
  'storage',
  'own row',
  'device rows',
  'no device',
])('changes nothing on %s failure', async (reason) => {
  await join(b, second);
  if (reason === 'wallet') mockConfirmed.mockRejectedValueOnce(Error('locked'));
  if (reason === 'malformed JSON' || reason === 'invalid record')
    await AsyncStorage.setItem(
      '@messages/groups/account/' + b,
      reason === 'malformed JSON' ? '{' : '{}'
    );
  if (reason === 'storage')
    mockConfirmed.mockImplementationOnce(async () => {
      jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(Error('disk'));
      return mockWallet;
    });
  if (reason === 'own row')
    readOwn
      .mockResolvedValueOnce({ data: rows.get(a), error: null })
      .mockResolvedValueOnce({ data: undefined, error: { message: b } });
  if (reason === 'device rows')
    mockTable.select.mockImplementationOnce(() => {
      throw Error('offline');
    });
  if (reason === 'no device') device.deviceId = null;
  await refresh();
  expect(remove).not.toHaveBeenCalled();
  expect(mockTable.upsert).not.toHaveBeenCalled();
  if (reason === 'no device') expect(mockTable.select).not.toHaveBeenCalled();
  if (reason === 'no device' || reason === 'device rows')
    expect(mockConfirmed).not.toHaveBeenCalled();
  expect(JSON.stringify(jest.mocked(console.warn).mock.calls)).not.toContain(b);
});

it.each([
  ['wipe', runWipeResets],
  ['deletion', invalidateAccountSubscribePasses],
] as const)('a %s at the last read stops both writes', async (_, cancel) => {
  readOwn.mockImplementationOnce(async (address) => {
    const data = rows.get(address);
    cancel();
    return { data, error: null };
  });
  await refresh();
  expect(readOwn).toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  expect(mockTable.upsert).not.toHaveBeenCalled();
});

it.each([
  ['wipe', runWipeResets],
  ['deletion', invalidateAccountSubscribePasses],
] as const)('a %s after cleanup stops the insert', async (_, cancel) => {
  remove.mockImplementationOnce(async () => {
    cancel();
    return { error: null };
  });
  await refresh();
  expect(remove).toHaveBeenCalled();
  expect(mockTable.upsert).not.toHaveBeenCalled();
});

it('checks the launch token even when the launch run starts late', async () => {
  const token = takeAccountSubscribeToken();
  invalidateAccountSubscribePasses();
  await refresh(token);
  expect(remove).not.toHaveBeenCalled();
  expect(mockTable.upsert).not.toHaveBeenCalled();
});

it('serializes simultaneous calls and re-reads changes during an insert', async () => {
  let release!: () => void;
  mockTable.upsert.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    seed(group);
    return { error: null };
  });
  const first = refresh();
  const simultaneous = refresh();
  await flush();
  expect(mockConfirmed).toHaveBeenCalledTimes(1);
  await join(a, group, true);
  const later = refresh();
  await flush();
  expect(mockConfirmed).toHaveBeenCalledTimes(1);
  release();
  await Promise.all([first, simultaneous, later]);
  expect(rows.has(group)).toBe(false);
  expect(remove).toHaveBeenLastCalledWith([group]);
});

it('takes a fresh token at the start of a queued run after deletion', async () => {
  let release!: () => void;
  readOwn.mockImplementationOnce(async (address) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { data: rows.get(address), error: null };
  });
  const first = refresh();
  await flush();
  const queued = refresh();
  invalidateAccountSubscribePasses();
  mockWallet.accounts.shift();
  await join(b, second);
  release();
  await Promise.all([first, queued]);
  expect(mockTable.upsert).toHaveBeenCalledTimes(1);
  expect(rows.has(group)).toBe(false);
  expect(rows.has(second)).toBe(true);
});

it('validates addresses and absorbs a rejected group upsert', async () => {
  mockTable.upsert.mockRejectedValueOnce(Error(group));
  await notificationService.subscribeGroups(
    ['A'.repeat(58), group],
    takeAccountSubscribeToken()
  );
  expect(
    mockTable.upsert.mock.calls[0][0].map((row) => row.account_address)
  ).toEqual([group]);
});

async function deleteMember(id: string, address: string) {
  useWalletStore.setState({
    wallet: { ...mockWallet, activeAccountId: '2' } as never,
  });
  await useWalletStore
    .getState()
    .deleteAccount(id, { address, type: AccountType.WATCH, keyless: true });
  await flush();
}

it('preserves a shared row until the last member is removed', async () => {
  await join(b);
  seed(group);
  await deleteMember('0', a);
  expect(rows.has(group)).toBe(true);
  expect(rows.has(stale)).toBe(false);
  await deleteMember('1', b);
  expect(rows.has(group)).toBe(false);
});

it('clears every row of this phone when the last account is removed', async () => {
  mockWallet.accounts = mockWallet.accounts.slice(0, 1);
  seed(group);
  await deleteMember('0', a);
  await flush();
  expect(rows.size).toBe(0);
});

it('refreshes even if removing the account record fails', async () => {
  seed(group);
  jest.mocked(AsyncStorage.removeItem).mockRejectedValueOnce(Error('disk'));
  await deleteMember('0', a);
  expect(rows.has(group)).toBe(false);
});

it('deleting a duplicate leaves the shared address and subscription alone', async () => {
  mockWallet.accounts.push({ id: 'copy', address: a });
  seed(group);
  await deleteMember('0', a);
  expect(rows.has(a)).toBe(true);
  expect(rows.has(group)).toBe(true);
  expect(mockConfirmed).not.toHaveBeenCalled();
});

it.each(['user', 'signer'])(
  'launch and membership listener follow %s mode and teardown',
  async (mode) => {
    mockMode = mode;
    seed(group);
    jest.spyOn(notificationService, 'initialize').mockResolvedValue();
    jest
      .spyOn(notificationService, 'registerPushToken')
      .mockResolvedValue('token');
    jest.spyOn(useWalletStore.getState(), 'initialize').mockResolvedValue();
    const cleanupRef: { current: (() => void) | undefined } = {
      current: undefined,
    };
    await initializeServices({
      cleanupRef,
      navigationRef: { current: null },
      initializeNetwork: async () => {},
    });
    await flush();
    try {
      expect(cleanupRef.current).toBeDefined();
      expect(rows.has(group)).toBe(true);
      expect(rows.has(stale)).toBe(mode === 'signer');
      expect(rows.has(c)).toBe(mode === 'user');
      await join(a, group, true);
      await flush();
      expect(rows.has(group)).toBe(mode === 'signer');
    } finally {
      cleanupRef.current?.();
    }
    const calls = mockTable.select.mock.calls.length;
    await join(a);
    await flush();
    expect(mockTable.select).toHaveBeenCalledTimes(calls);
    if (mode === 'signer') expect(calls).toBe(0);
  }
);

it.each(['wipe', 'deletion', 'failed marker'])(
  'checks the clear marker, wipe and token immediately before sending (%s)',
  async (reason) => {
    const token = takeAccountSubscribeToken();
    jest.mocked(AsyncStorage.getItem).mockImplementationOnce(async () => {
      if (reason === 'failed marker') throw Error('disk');
      if (reason === 'wipe') runWipeResets();
      else invalidateAccountSubscribePasses();
      return null;
    });
    await notificationService.subscribeGroups([group], token);
    expect(mockTable.upsert).not.toHaveBeenCalled();
  }
);

it('a device clear waits for a group insert already sent', async () => {
  let release!: () => void;
  mockTable.upsert.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    seed(group);
    return { error: null };
  });
  const sent = notificationService.subscribeGroups(
    [group],
    takeAccountSubscribeToken()
  );
  await flush();
  runWipeResets();
  await flush();
  expect(rows.has(a)).toBe(true);
  release();
  await sent;
  await flush();
  expect(rows.size).toBe(0);
});

it('drops group push when the last joined wallet account leaves the list', async () => {
  seed(group);
  await join(b);
  jest.spyOn(notificationService, 'initialize').mockResolvedValue();
  jest
    .spyOn(notificationService, 'registerPushToken')
    .mockResolvedValue('token');
  jest.spyOn(useWalletStore.getState(), 'initialize').mockResolvedValue();
  const cleanupRef: { current: (() => void) | undefined } = {
    current: undefined,
  };
  await initializeServices({
    cleanupRef,
    navigationRef: { current: null },
    initializeNetwork: async () => {},
  });
  try {
    await flush();
    updateMembership(group, [b, c]);
    await flush();
    expect(rows.has(group)).toBe(true);
    updateMembership(group, [c, second]);
    await flush();
    expect(rows.has(group)).toBe(false);
    expect(remove).toHaveBeenLastCalledWith([group]);
  } finally {
    cleanupRef.current?.();
    runWipeResets();
  }
});
