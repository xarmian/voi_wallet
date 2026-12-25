jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * Regression test for TASK-243.
 *
 * AppNavigator's service-boot effect declared `initializeServices` as an async
 * function that RETURNED a teardown closure (WalletConnect session_proposal /
 * session_request unregister + extensionDeepLinkHandler.cleanup /
 * notificationService.cleanup). The effect invoked it as a bare statement, so
 * that returned closure was wrapped in a Promise and DISCARDED — the effect
 * returned `undefined` and no teardown ever ran on unmount.
 *
 * The fix hoists the teardown into a `cleanupRef` the async boot assigns, which
 * the effect's SYNCHRONOUS return invokes on unmount. Mounting the full
 * AppNavigator under jest is impractical (its ~70-screen native module graph
 * won't load), so the boot body was extracted verbatim into
 * `serviceBootstrap.ts` (deps injected) — the smallest unit that still exercises
 * the REAL init + teardown wiring. This test drives that unit directly:
 * it runs the real boot, then invokes the captured teardown (the unmount
 * simulation) and asserts every unregister/cleanup fires.
 *
 * All services/stores are mocked as opaque effect sinks — the test only asserts
 * the wiring calls them; no key/mnemonic/network material is fabricated.
 */

import { initializeServices } from '../serviceBootstrap';
import { isAccountSubscribeTokenCurrent } from '@/services/notifications/subscribePass';
import { settleLegacyQueue } from '@/services/walletconnect/legacyQueueMigration';

// --- Mock leaves (all prefixed `mock` so jest can hoist them into factories) ---
const mockWcService = {
  initialize: jest.fn(async () => {}),
  on: jest.fn(),
  off: jest.fn(),
};
const mockDeepLinkService = {
  setNavigationRef: jest.fn(),
  listenToV1: jest.fn(),
  initialize: jest.fn(async () => {}),
  testDeepLink: jest.fn(async () => {}),
  cleanup: jest.fn(),
};
const mockExtensionDeepLinkHandler = {
  initialize: jest.fn(),
  cleanup: jest.fn(),
};
const mockNotificationService = {
  getDeviceId: () => 'device',
  initialize: jest.fn(async () => {}),
  registerPushToken: jest.fn(async () => null as string | null),
  subscribeAllAccounts: jest.fn(
    async (_accounts: unknown[], _subscribeToken?: number) => {}
  ),
  removeStaleSubscriptions: jest.fn(
    async (
      _readWalletAddresses: () => Promise<string[] | null>,
      _subscribeToken: number
    ) => {}
  ),
  cleanup: jest.fn(),
};
// Mutable app mode driven per test ('user' vs 'signer').
let mockAppMode = 'user';

jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: {
    getState: () => ({ initialize: jest.fn(async () => {}) }),
  },
  getAppModeEarly: jest.fn(async () => mockAppMode),
}));

jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({ initialize: jest.fn(async () => {}) }),
  },
}));

jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: { getInstance: jest.fn(() => mockWcService) },
}));

jest.mock('@/services/deeplink', () => ({
  DeepLinkService: { getInstance: jest.fn(() => mockDeepLinkService) },
}));

// Getter exports: jest hoists these factories above the `const mock*`
// declarations, so a direct reference would capture `undefined`. A getter
// defers the read to use-time, once the consts are initialized.
jest.mock('@/services/deeplink/extensionHandler', () => ({
  get extensionDeepLinkHandler() {
    return mockExtensionDeepLinkHandler;
  },
}));

jest.mock('@/services/walletconnect/utils', () => ({
  isWalletConnectUri: jest.fn(() => false),
}));

jest.mock('@/services/notifications', () => ({
  get notificationService() {
    return mockNotificationService;
  },
}));

const mockGetCurrentWallet = jest.fn(
  async (): Promise<{ accounts: unknown[] } | null> => null
);

const mockGetCurrentWalletConfirmed = jest.fn(
  async (): Promise<{ accounts: { address: string }[] } | null> => null
);

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: () => mockGetCurrentWallet(),
    getCurrentWalletConfirmed: () => mockGetCurrentWalletConfirmed(),
  },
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

const makeCleanupRef = () => ({
  current: undefined as (() => void) | undefined,
});

describe('serviceBootstrap.initializeServices — TASK-243 teardown wiring', () => {
  beforeEach(() => {
    // jest.config `clearMocks: true` resets call history but NOT implementations
    // (mockResolvedValue survives), so restore the defaults the boot path reads.
    mockAppMode = 'user';
    mockGetCurrentWallet.mockResolvedValue(null);
    mockNotificationService.registerPushToken.mockResolvedValue(null);
  });

  it('captures a teardown that unregisters BOTH WalletConnect handlers and cleans up deep-link + notifications on unmount', async () => {
    const cleanupRef = makeCleanupRef();
    const initializeNetwork = jest.fn(async () => {});

    await initializeServices({
      navigationRef: { current: null },
      initializeNetwork,
      cleanupRef,
    });

    // Init actually ran and the WC handler registration (unchanged by the fix)
    // is reachable for BOTH events.
    expect(initializeNetwork).toHaveBeenCalledTimes(1);
    expect(mockWcService.on).toHaveBeenCalledWith(
      'session_proposal',
      expect.any(Function)
    );
    expect(mockWcService.on).toHaveBeenCalledWith(
      'session_request',
      expect.any(Function)
    );

    // The core of the fix: a teardown was actually captured (before, it was
    // wrapped in a discarded Promise and lost).
    expect(typeof cleanupRef.current).toBe('function');

    // ...and nothing has torn down yet — the teardown only runs on unmount.
    expect(mockWcService.off).not.toHaveBeenCalled();
    expect(mockExtensionDeepLinkHandler.cleanup).not.toHaveBeenCalled();
    expect(mockNotificationService.cleanup).not.toHaveBeenCalled();
    expect(mockDeepLinkService.cleanup).not.toHaveBeenCalled();

    // Simulate the effect's synchronous unmount cleanup.
    cleanupRef.current!();

    // BOTH WalletConnect handlers are unregistered...
    expect(mockWcService.off).toHaveBeenCalledWith(
      'session_proposal',
      expect.any(Function)
    );
    expect(mockWcService.off).toHaveBeenCalledWith(
      'session_request',
      expect.any(Function)
    );
    // ...and the deep-link + notification services are cleaned up.
    expect(mockExtensionDeepLinkHandler.cleanup).toHaveBeenCalledTimes(1);
    expect(mockNotificationService.cleanup).toHaveBeenCalledTimes(1);
    // TASK-381: the deep-link Linking subscription + route queue too.
    expect(mockDeepLinkService.cleanup).toHaveBeenCalledTimes(1);
  });

  it('tears services down IMMEDIATELY when the effect already unmounted before boot completed (isDisposed)', async () => {
    // Models a fast unmount / Fast Refresh before boot finished: the effect's
    // synchronous cleanup already ran (no-op, teardown did not exist yet), so
    // the boot must not leave the WalletConnect handlers registered against a
    // dead navigator — it runs the teardown as soon as it is assigned.
    const cleanupRef = makeCleanupRef();

    await initializeServices({
      navigationRef: { current: null },
      initializeNetwork: jest.fn(async () => {}),
      cleanupRef,
      isDisposed: () => true,
    });

    // Handlers were registered during boot...
    expect(mockWcService.on).toHaveBeenCalledWith(
      'session_proposal',
      expect.any(Function)
    );
    expect(mockWcService.on).toHaveBeenCalledWith(
      'session_request',
      expect.any(Function)
    );
    // ...and torn straight back down because the component was already gone.
    expect(mockWcService.off).toHaveBeenCalledWith(
      'session_proposal',
      expect.any(Function)
    );
    expect(mockWcService.off).toHaveBeenCalledWith(
      'session_request',
      expect.any(Function)
    );
    expect(mockExtensionDeepLinkHandler.cleanup).toHaveBeenCalledTimes(1);
    expect(mockNotificationService.cleanup).toHaveBeenCalledTimes(1);
  });

  it('does NOT auto-tear-down when still mounted (isDisposed false) — teardown waits for unmount', async () => {
    const cleanupRef = makeCleanupRef();

    await initializeServices({
      navigationRef: { current: null },
      initializeNetwork: jest.fn(async () => {}),
      cleanupRef,
      isDisposed: () => false,
    });

    // A teardown is captured but must NOT have run — the component is live.
    expect(typeof cleanupRef.current).toBe('function');
    expect(mockWcService.off).not.toHaveBeenCalled();
    expect(mockExtensionDeepLinkHandler.cleanup).not.toHaveBeenCalled();
    expect(mockNotificationService.cleanup).not.toHaveBeenCalled();
  });

  it('in signer mode, the captured teardown skips the network-service cleanup (air-gapped: nothing was registered)', async () => {
    mockAppMode = 'signer';
    const cleanupRef = makeCleanupRef();

    await initializeServices({
      navigationRef: { current: null },
      initializeNetwork: jest.fn(async () => {}),
      cleanupRef,
    });

    // A teardown is still captured (the ref is always assigned)...
    expect(typeof cleanupRef.current).toBe('function');

    // ...but signer mode never boots the network services, so nothing was
    // registered and running the teardown must be a safe no-op.
    expect(mockWcService.on).not.toHaveBeenCalled();

    cleanupRef.current!();

    expect(mockWcService.off).not.toHaveBeenCalled();
    expect(mockExtensionDeepLinkHandler.cleanup).not.toHaveBeenCalled();
    expect(mockNotificationService.cleanup).not.toHaveBeenCalled();
  });
});

/**
 * TASK-192. The deferred per-account subscribe is fire-and-forget over a wallet
 * snapshot, and since it now ends in ONE batched write the gap between snapshot
 * and write is a real window. Teardown must be able to cancel it — teardown
 * removes listeners, it does not await or abort this work, so without the token
 * an unmounted session would still write. This spec pins the boot side: a token
 * is taken and handed to the pass, and the captured teardown invalidates it.
 */
describe('serviceBootstrap.initializeServices — deferred subscribe abort token (TASK-192)', () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    mockAppMode = 'user';
    mockGetCurrentWallet.mockResolvedValue({ accounts: [{ id: 'acct-1' }] });
    mockNotificationService.registerPushToken.mockResolvedValue('expo-token');
  });

  it('registers without prompting and skips account subscriptions when no token is available (TASK-433)', async () => {
    mockNotificationService.registerPushToken.mockResolvedValue(null);
    const cleanupRef = makeCleanupRef();

    await initializeServices({
      navigationRef: { current: null },
      initializeNetwork: jest.fn(async () => {}),
      cleanupRef,
    });
    await flush();

    expect(mockNotificationService.registerPushToken).toHaveBeenCalledWith({
      prompt: false,
    });
    expect(mockNotificationService.subscribeAllAccounts).not.toHaveBeenCalled();
    cleanupRef.current!();
  });

  it('hands the deferred subscribe a live token, which the teardown then invalidates', async () => {
    const cleanupRef = makeCleanupRef();

    await initializeServices({
      navigationRef: { current: null },
      initializeNetwork: jest.fn(async () => {}),
      cleanupRef,
    });
    await flush();

    expect(mockNotificationService.subscribeAllAccounts).toHaveBeenCalledTimes(
      1
    );
    const [, subscribeToken] =
      mockNotificationService.subscribeAllAccounts.mock.calls[0];
    expect(typeof subscribeToken).toBe('number');

    // Still mounted: the pass is allowed to write.
    expect(isAccountSubscribeTokenCurrent(subscribeToken!)).toBe(true);

    // Unmount. The pass may still be in flight; its token must now be stale.
    cleanupRef.current!();

    expect(isAccountSubscribeTokenCurrent(subscribeToken!)).toBe(false);
  });

  it('takes the token BEFORE the deferred pass awaits the wallet, so a teardown during that await still cancels it', async () => {
    // The token must be taken synchronously at launch. Taken one await later —
    // after getCurrentWallet() resolves — it would be minted AFTER an unmount
    // that happened in the meantime, and would therefore still look current:
    // the pass would go on to write for a dead session. Pin the ordering by
    // holding the deferred wallet read open across the teardown.
    const wallet = { accounts: [{ id: 'acct-1' }] };
    let releaseDeferredWallet!: () => void;
    mockGetCurrentWallet
      // Boot-time read (decides shouldSubscribeAccounts) resolves normally...
      .mockImplementationOnce(async () => wallet)
      // ...the deferred pass's re-read hangs until the test releases it.
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseDeferredWallet = () => resolve(wallet);
          })
      );

    const cleanupRef = makeCleanupRef();

    await initializeServices({
      navigationRef: { current: null },
      initializeNetwork: jest.fn(async () => {}),
      cleanupRef,
    });
    await flush();

    // The pass is parked on the wallet read; nothing has been subscribed yet.
    expect(mockNotificationService.subscribeAllAccounts).not.toHaveBeenCalled();

    // Unmount WHILE the read is still outstanding.
    cleanupRef.current!();

    releaseDeferredWallet();
    await flush();

    // The pass resumed and called through — with the token it minted at
    // launch, which the teardown has already invalidated.
    expect(mockNotificationService.subscribeAllAccounts).toHaveBeenCalledTimes(
      1
    );
    const [, subscribeToken] =
      mockNotificationService.subscribeAllAccounts.mock.calls[0];
    expect(isAccountSubscribeTokenCurrent(subscribeToken!)).toBe(false);
  });
});

describe('serviceBootstrap.initializeServices — stale subscription cleanup', () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const boot = async () => {
    const cleanupRef = makeCleanupRef();
    await initializeServices({
      navigationRef: { current: null },
      initializeNetwork: jest.fn(async () => {}),
      cleanupRef,
    });
    await flush();
    return cleanupRef;
  };

  beforeEach(() => {
    mockAppMode = 'user';
    mockGetCurrentWallet.mockResolvedValue({ accounts: [{ id: 'acct-1' }] });
    mockNotificationService.registerPushToken.mockResolvedValue('expo-token');
  });

  it('runs after the subscribe pass, with the same token', async () => {
    let finishPass!: () => void;
    mockNotificationService.subscribeAllAccounts.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishPass = resolve;
        })
    );

    // Boot completes while the pass is still running.
    const cleanupRef = await boot();
    expect(mockNotificationService.subscribeAllAccounts).toHaveBeenCalledTimes(
      1
    );
    expect(
      mockNotificationService.removeStaleSubscriptions
    ).not.toHaveBeenCalled();

    finishPass();
    await flush();
    expect(
      mockNotificationService.removeStaleSubscriptions
    ).toHaveBeenCalledTimes(1);
    const [, token] =
      mockNotificationService.removeStaleSubscriptions.mock.calls[0];
    expect(token).toBe(
      mockNotificationService.subscribeAllAccounts.mock.calls[0][1]
    );
    cleanupRef.current!();
  });

  it('reads the wallet with the confirmed read: addresses, null without a wallet, a throw when unreadable', async () => {
    const cleanupRef = await boot();
    const [readWalletAddresses] =
      mockNotificationService.removeStaleSubscriptions.mock.calls[0];

    mockGetCurrentWalletConfirmed.mockResolvedValueOnce({
      accounts: [{ address: 'ADDR1' }, { address: 'ADDR2' }],
    });
    await expect(readWalletAddresses()).resolves.toEqual(['ADDR1', 'ADDR2']);
    mockGetCurrentWalletConfirmed.mockResolvedValueOnce(null);
    await expect(readWalletAddresses()).resolves.toBeNull();
    mockGetCurrentWalletConfirmed.mockRejectedValueOnce(new Error('locked'));
    await expect(readWalletAddresses()).rejects.toThrow('locked');
    cleanupRef.current!();
  });

  it('still runs when the subscribe pass rejects', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockNotificationService.subscribeAllAccounts.mockRejectedValueOnce(
      new Error('offline')
    );

    const cleanupRef = await boot();

    expect(
      mockNotificationService.removeStaleSubscriptions
    ).toHaveBeenCalledTimes(1);
    cleanupRef.current!();
    warn.mockRestore();
  });

  it('does not run when accounts are not subscribed at launch', async () => {
    mockNotificationService.registerPushToken.mockResolvedValue(null);

    const cleanupRef = await boot();

    expect(mockNotificationService.registerPushToken).toHaveBeenCalledTimes(1);
    expect(
      mockNotificationService.removeStaleSubscriptions
    ).not.toHaveBeenCalled();
    cleanupRef.current!();
  });
});

describe('serviceBootstrap.initializeServices — legacy queue migration order', () => {
  beforeEach(() => {
    mockAppMode = 'user';
    mockGetCurrentWallet.mockResolvedValue(null);
    mockNotificationService.registerPushToken.mockResolvedValue(null);
    mockWcService.initialize.mockImplementation(async () => {});
  });

  it('does not answer the legacy queue until WalletConnect initialize resolves', async () => {
    let finishInit!: () => void;
    mockWcService.initialize.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishInit = resolve;
        })
    );

    const booting = initializeServices({
      navigationRef: { current: null },
      initializeNetwork: jest.fn(async () => {}),
      cleanupRef: makeCleanupRef(),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // initialize() is in flight, so no transport can send yet.
    expect(mockWcService.initialize).toHaveBeenCalledTimes(1);
    expect(settleLegacyQueue).not.toHaveBeenCalled();

    finishInit();
    await booting;

    expect(settleLegacyQueue).toHaveBeenCalledTimes(1);
  });

  it('leaves the legacy queue for the next launch when initialize fails', async () => {
    mockWcService.initialize.mockRejectedValueOnce(new Error('init failed'));
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    await initializeServices({
      navigationRef: { current: null },
      initializeNetwork: jest.fn(async () => {}),
      cleanupRef: makeCleanupRef(),
    });

    expect(mockWcService.initialize).toHaveBeenCalledTimes(1);
    expect(settleLegacyQueue).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
