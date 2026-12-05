// App start and the Falcon self-test. The self-test runs on the JS thread, so
// boot never runs it inline: in wallet mode it starts the shared idle-scheduled
// run only when the wallet it loaded holds a post-quantum account. The screens
// that offer post-quantum accounts start it themselves on mount.
// Also the launch reconcile of post-quantum upgrade markers: in the
// background once the wallet has loaded, never in signer mode, and never
// holding up or breaking boot. The same for wiring the post-quantum salt
// re-run, which waits for the first unlock itself.

import { initializeServices } from '../serviceBootstrap';
import { useExperimentalStore } from '@/store/experimentalStore';
import { startFalconSelfTest } from '@/services/secure/falcon/falconReady';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

jest.mock('@/services/secure/falcon/falconReady', () => ({
  startFalconSelfTest: jest.fn(async () => true),
}));

let mockWalletAccounts: { type: string }[] | undefined;
const mockWalletInitialize = jest.fn(async () => {});
const mockWalletRefresh = jest.fn(async () => {});

jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({
      initialize: mockWalletInitialize,
      refresh: mockWalletRefresh,
      wallet:
        mockWalletAccounts === undefined
          ? null
          : { accounts: mockWalletAccounts },
    }),
  },
}));

// Signer mode skips the network services; the reconcile tests switch to the
// wallet mode.
let mockAppMode = 'signer';
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: {
    getState: () => ({ initialize: jest.fn(async () => {}) }),
  },
  getAppModeEarly: jest.fn(async () => mockAppMode),
}));

const mockReconcile = jest.fn(async () => 0);
jest.mock('@/services/wallet/pendingUpgrades', () => ({
  reconcilePendingUpgrades: () => mockReconcile(),
}));

const mockRescanWire = jest.fn(() => () => {});
jest.mock('@/services/wallet/postQuantumRescan', () => ({
  startSaltRescanAfterUnlock: () => mockRescanWire(),
}));

jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: { getInstance: jest.fn() },
}));
jest.mock('@/services/deeplink', () => ({
  DeepLinkService: { getInstance: jest.fn() },
}));
jest.mock('@/services/deeplink/extensionHandler', () => ({
  extensionDeepLinkHandler: { initialize: jest.fn(), cleanup: jest.fn() },
}));
jest.mock('@/services/walletconnect/utils', () => ({
  isWalletConnectUri: jest.fn(() => false),
}));
jest.mock('@/services/notifications', () => ({
  notificationService: { cleanup: jest.fn() },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getCurrentWallet: jest.fn(async () => null) },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    initializeIfPersistedDevices: jest.fn(async () => false),
  },
}));
jest.mock('@/services/walletconnect/legacyQueueMigration', () => ({
  settleLegacyQueue: jest.fn(async () => {}),
}));
jest.mock('@/platform/detection', () => ({
  detectPlatform: jest.fn(() => 'mobile'),
}));

const start = jest.mocked(startFalconSelfTest);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function boot() {
  const cleanupRef = { current: undefined as (() => void) | undefined };
  await initializeServices({
    navigationRef: { current: null },
    initializeNetwork: jest.fn(async () => {}),
    cleanupRef,
  });
  await flush();
  return cleanupRef;
}

beforeEach(() => {
  mockWalletAccounts = undefined;
  mockAppMode = 'signer';
  mockReconcile.mockReset();
  mockReconcile.mockResolvedValue(0);
  mockRescanWire.mockReset();
  mockRescanWire.mockImplementation(() => () => {});
  mockWalletRefresh.mockClear();
  mockWalletInitialize.mockClear();
});

it('starts the self-test in wallet mode when the loaded wallet holds a post-quantum account', async () => {
  mockAppMode = 'wallet';
  mockWalletAccounts = [{ type: 'standard' }, { type: 'falcon' }];
  const cleanupRef = await boot();
  expect(mockWalletInitialize).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledTimes(1);
  cleanupRef.current?.();
});

it('does not start the self-test in signer mode even with a post-quantum account', async () => {
  mockAppMode = 'signer';
  mockWalletAccounts = [{ type: 'standard' }, { type: 'falcon' }];
  const cleanupRef = await boot();
  expect(mockWalletInitialize).toHaveBeenCalledTimes(1);
  expect(start).not.toHaveBeenCalled();
  cleanupRef.current?.();
});

it('starts nothing for a wallet without one', async () => {
  mockAppMode = 'wallet';
  mockWalletAccounts = [{ type: 'standard' }, { type: 'watch' }];
  const cleanupRef = await boot();
  expect(start).not.toHaveBeenCalled();
  cleanupRef.current?.();
});

it('a stale persisted post-quantum setting starts nothing', async () => {
  // An earlier version persisted a post-quantum setting in the experimental
  // store; hydrating it must not start the self-test at app start.
  mockAppMode = 'wallet';
  useExperimentalStore.setState({ postQuantumEnabled: true } as never);
  mockWalletAccounts = [{ type: 'standard' }];
  const cleanupRef = await boot();
  expect(start).not.toHaveBeenCalled();
  useExperimentalStore.setState({ postQuantumEnabled: false } as never);
  await flush();
  useExperimentalStore.setState({ postQuantumEnabled: true } as never);
  expect(start).not.toHaveBeenCalled();
  cleanupRef.current?.();
});

describe('the launch reconcile of upgrade markers', () => {
  beforeEach(() => {
    mockAppMode = 'user';
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('runs once, after the wallet has loaded', async () => {
    let loaded!: () => void;
    mockWalletInitialize.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          loaded = resolve;
        })
    );
    const cleanupRef = await boot();
    expect(mockReconcile).not.toHaveBeenCalled();
    loaded();
    await flush();
    expect(mockReconcile).toHaveBeenCalledTimes(1);
    cleanupRef.current?.();
  });

  it('does not hold up boot', async () => {
    mockReconcile.mockImplementation(() => new Promise(() => {}));
    const cleanupRef = await boot();
    expect(mockReconcile).toHaveBeenCalledTimes(1);
    expect(cleanupRef.current).toBeDefined();
    cleanupRef.current?.();
  });

  it('refreshes the wallet only when it cleared a marker', async () => {
    let cleanupRef = await boot();
    expect(mockWalletRefresh).not.toHaveBeenCalled();
    cleanupRef.current?.();

    mockReconcile.mockResolvedValue(1);
    cleanupRef = await boot();
    expect(mockWalletRefresh).toHaveBeenCalledTimes(1);
    cleanupRef.current?.();
  });

  it('a failing reconcile or refresh does not break boot', async () => {
    mockReconcile.mockRejectedValue(new Error('unexpected'));
    let cleanupRef = await boot();
    expect(cleanupRef.current).toBeDefined();
    cleanupRef.current?.();

    mockReconcile.mockResolvedValue(1);
    mockWalletRefresh.mockRejectedValueOnce(new Error('refresh failed'));
    cleanupRef = await boot();
    expect(cleanupRef.current).toBeDefined();
    cleanupRef.current?.();
  });

  it('never runs in signer mode', async () => {
    mockAppMode = 'signer';
    const cleanupRef = await boot();
    expect(mockReconcile).not.toHaveBeenCalled();
    cleanupRef.current?.();
  });
});

describe('the post-quantum salt re-run wiring', () => {
  beforeEach(() => {
    mockAppMode = 'user';
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('is wired once, after the wallet has loaded', async () => {
    let loaded!: () => void;
    mockWalletInitialize.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          loaded = resolve;
        })
    );
    const cleanupRef = await boot();
    expect(mockRescanWire).not.toHaveBeenCalled();
    loaded();
    await flush();
    expect(mockRescanWire).toHaveBeenCalledTimes(1);
    cleanupRef.current?.();
  });

  it('a wiring that throws does not break boot', async () => {
    mockRescanWire.mockImplementation(() => {
      throw new Error('unexpected');
    });
    const cleanupRef = await boot();
    expect(mockRescanWire).toHaveBeenCalledTimes(1);
    expect(cleanupRef.current).toBeDefined();
    cleanupRef.current?.();
  });

  it('is never wired in signer mode', async () => {
    mockAppMode = 'signer';
    const cleanupRef = await boot();
    expect(mockRescanWire).not.toHaveBeenCalled();
    cleanupRef.current?.();
  });
});
