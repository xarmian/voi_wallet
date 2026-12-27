jest.mock('@/services/messaging/keyDerivation', () => ({
  clearMessagingKeyCache: jest.fn(),
}));

jest.mock('expo-local-authentication', () => ({
  __esModule: true,
  hasHardwareAsync: jest.fn(),
  isEnrolledAsync: jest.fn(),
  authenticateAsync: jest.fn(),
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    hasPin: jest.fn(),
    isBiometricEnabled: jest.fn(),
    verifyPin: jest.fn(),
    checkPin: require('@/__tests__/fixtures/checkPinMock').checkPinMock,
    getBiometricSecret: jest.fn(),
    clearPrivateKeyCache: jest.fn(),
  },
}));
jest.mock('@/services/secure/biometricUnlock', () => ({
  unlockVaultWithBiometrics: jest.fn(),
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    getPrivateKey: jest.fn(),
    getSigningInfo: jest.fn(),
    getLedgerSigningInfo: jest.fn(),
  },
}));
jest.mock('@/services/transactions/unifiedSigner', () => {
  const signTransaction = jest.fn();
  return {
    signsSequentially: (request: unknown) =>
      jest
        .requireActual('@/services/transactions/unifiedSigner')
        .signsSequentially(request),
    UnifiedTransactionSigner: {
      getInstance: () => ({ signTransaction }),
    },
  };
});
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: jest.fn(),
    getCurrentWallet: jest.fn(),
  },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    startDiscovery: jest.fn(async () => () => {}),
    on: jest.fn(),
    off: jest.fn(),
    getConnectedDevice: jest.fn(),
    getDevices: jest.fn(),
    connect: jest.fn(),
  },
  LedgerDeviceInfo: class {},
}));
jest.mock('@/services/ledger/algorand', () => ({
  ledgerAlgorandService: { verifyApp: jest.fn() },
  LedgerAlgorandService: { isCurrentlySigningTransaction: jest.fn() },
}));
jest.mock('@/store/walletStore', () => ({ getRekeyStateStrict: jest.fn() }));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: jest.fn(() => ({
      getCurrentNetworkId: () => 'voi-mainnet',
    })),
  },
}));
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: {
    getInstance: () => ({ getApprovedAccountsForChain: () => [] }),
  },
}));
jest.mock('@/services/transactions', () => ({
  TransactionService: { buildTransaction: jest.fn() },
}));

import { AppState } from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SecureKeyManager } from '@/services/secure/keyManager';
import {
  UnifiedTransactionSigner,
  UnifiedTransactionRequest,
  UnifiedSigningCallbacks,
} from '@/services/transactions/unifiedSigner';
import { MultiAccountWalletService } from '@/services/wallet';
import { ledgerTransportService } from '@/services/ledger/transport';
import {
  ledgerAlgorandService,
  LedgerAlgorandService,
} from '@/services/ledger/algorand';
import { AppLockSignal } from '@/services/secure/appLockState';
import { AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import { TransactionAuthController } from '../transactionAuthController';

const signer = UnifiedTransactionSigner.getInstance()
  .signTransaction as jest.Mock;
const transport = ledgerTransportService as unknown as Record<
  string,
  jest.Mock
>;
const DEVICE = { id: 'device', connected: true, type: 'ble', name: 'Nano' };

const request = (): UnifiedTransactionRequest => ({
  type: 'voi_transfer',
  account: {
    address: 'ADDR',
    type: AccountType.LEDGER,
  } as UnifiedTransactionRequest['account'],
  networkId: NetworkId.VOI_MAINNET,
  transferParams: {
    from: 'ADDR',
    to: 'ADDR',
    amount: 1,
    networkId: NetworkId.VOI_MAINNET,
  } as UnifiedTransactionRequest['transferParams'],
});

type Internals = {
  hasStartedSigning: boolean;
  hasSubmittedToNetwork: boolean;
  signerRunToken: symbol | null;
  updateState: (patch: { ledgerStatus: 'ready' }) => void;
  maybeStartSigningIfReady: () => Promise<void>;
  acquireFlowDiscovery: () => Promise<void>;
};
const internals = (controller: TransactionAuthController) =>
  controller as unknown as Internals;

const flush = async () => {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
};

/** Run the handler the controller registered for a transport event. */
const emit = (event: string, payload: unknown) => {
  const call = transport.on.mock.calls.find(([name]) => name === event);
  expect(call).toBeDefined();
  void (call![1] as (info: unknown) => Promise<void>)(payload);
};

/** The transport's 'disconnected' handler the controller registered. */
const fireDisconnected = () => {
  const call = transport.on.mock.calls.find(
    ([event]) => event === 'disconnected'
  );
  expect(call).toBeDefined();
  (call![1] as () => void)();
};

let release: (() => void) | null;
let captured: UnifiedSigningCallbacks | null;

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  Object.defineProperty(AppState, 'currentState', {
    configurable: true,
    writable: true,
    value: 'active',
  });
  jest
    .spyOn(AppState, 'addEventListener')
    .mockReturnValue({ remove: jest.fn() });
  AppLockSignal.setUnlocked(true);
  (AccountSecureStorage.hasPin as jest.Mock).mockResolvedValue(true);
  (AccountSecureStorage.isBiometricEnabled as jest.Mock).mockResolvedValue(
    false
  );
  (LocalAuthentication.hasHardwareAsync as jest.Mock).mockResolvedValue(false);
  (LocalAuthentication.isEnrolledAsync as jest.Mock).mockResolvedValue(false);
  (SecureKeyManager.getSigningInfo as jest.Mock).mockResolvedValue({
    signingAddress: 'ADDR',
    canSign: true,
  });
  (SecureKeyManager.getLedgerSigningInfo as jest.Mock).mockResolvedValue({
    deviceId: 'device',
    derivationPath: [1],
  });
  (MultiAccountWalletService.getAllAccounts as jest.Mock).mockResolvedValue([
    { address: 'ADDR', type: AccountType.LEDGER },
  ]);
  transport.on.mockReset();
  transport.getDevices.mockReturnValue([DEVICE]);
  transport.getConnectedDevice.mockReturnValue(DEVICE);
  transport.startDiscovery.mockResolvedValue(() => {});
  (ledgerAlgorandService.verifyApp as jest.Mock).mockResolvedValue(undefined);
  (
    LedgerAlgorandService.isCurrentlySigningTransaction as jest.Mock
  ).mockReturnValue(false);
  release = null;
  captured = null;
  // The device signs, the send is issued, and the network has not answered.
  signer.mockReset().mockImplementation(
    (_req: UnifiedTransactionRequest, callbacks: UnifiedSigningCallbacks) =>
      new Promise<void>((resolve) => {
        captured = callbacks;
        callbacks.onLedgerPrompt?.({ index: 1, total: 1 });
        callbacks.onLedgerSigned?.({ index: 1, total: 1 });
        callbacks.onNetworkSubmit?.();
        release = resolve;
      })
  );
});
afterEach(() => {
  AppLockSignal.setUnlocked(false);
  jest.clearAllTimers();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function processingWithDeviceLost() {
  const controller = new TransactionAuthController();
  // Not awaited: the flow resolves only when the signer does.
  void controller.initializeSigningFlow(request());
  await flush();
  expect(signer).toHaveBeenCalledTimes(1);
  expect(controller.getState().state).toBe('processing');
  fireDisconnected();
  // The send was issued, so the disconnect changes nothing.
  expect(controller.getState()).toMatchObject({
    state: 'processing',
    ledgerDevice: DEVICE,
  });
  return controller;
}

async function finish(controller: TransactionAuthController) {
  captured?.onNetworkConfirmed?.('TXID', true);
  release?.();
  await flush();
  controller.cleanup();
}

describe('processingTryAgainDoesNotSignTwice', () => {
  it('when retry is called after the send', async () => {
    const controller = await processingWithDeviceLost();
    void controller.retryLedgerConnection();
    await flush();
    expect(signer).toHaveBeenCalledTimes(1);
    await finish(controller);
  });

  // Isolates the signer-run token: the start latch and the submit marker are
  // forced open, so only the live signer keeps a second signing out.
  it('with only the signer-run token left', async () => {
    const controller = await processingWithDeviceLost();
    internals(controller).hasStartedSigning = false;
    internals(controller).hasSubmittedToNetwork = false;
    void controller.retryLedgerConnection();
    await flush();
    expect(signer).toHaveBeenCalledTimes(1);
    await finish(controller);
  });
});

// Isolates the submit marker in maybeStartSigningIfReady: the start latch and the
// signer-run token are both forced open, and the check is called directly with
// the device reported ready, since every public path into it already stops
// once the send is issued.
it('submittedFlowNeverRestartsSigning', async () => {
  const controller = await processingWithDeviceLost();
  internals(controller).hasStartedSigning = false;
  internals(controller).signerRunToken = null;
  internals(controller).updateState({ ledgerStatus: 'ready' });
  void internals(controller).maybeStartSigningIfReady();
  await flush();
  expect(signer).toHaveBeenCalledTimes(1);
  await finish(controller);
});

// A failure that reaches the controller's catch after the send was issued must
// not prepare a retry: no return to 'authenticating' and no second signing.
it('submittedFlowSkipsPrepareForRetry', async () => {
  signer.mockImplementationOnce(
    async (
      _req: UnifiedTransactionRequest,
      callbacks: UnifiedSigningCallbacks
    ) => {
      callbacks.onNetworkSubmit?.();
      throw new Error('Ledger device not connected');
    }
  );
  const controller = new TransactionAuthController();
  void controller.initializeSigningFlow(request());
  await flush();
  expect(signer).toHaveBeenCalledTimes(1);
  // The send was issued, so no retry is prepared, and the flow does not stay
  // on a 'processing' spinner the modal cannot close: it ends in 'error',
  // as onError does for a failure after submit.
  expect(controller.getState().state).toBe('error');
  expect(controller.getState().error?.message).toMatch(/not connected/i);
  expect(internals(controller).hasStartedSigning).toBe(true);
  controller.cleanup();
});

// A device lost while signing restarts discovery for the retry, and the flow
// reaches ready again before that discovery start settles: the hold it then
// returns is released at once, not kept for the rest of the flow.
it('discoveryHoldLandingAfterReadyIsReleasedAtOnce', async () => {
  const releases: jest.Mock[] = [];
  let settleRetryStart!: () => void;
  transport.startDiscovery.mockImplementation(() => {
    const release = jest.fn();
    releases.push(release);
    // The second start is the one the retry preparation takes.
    if (releases.length === 2) {
      return new Promise((resolve) => {
        settleRetryStart = () => resolve(release);
      });
    }
    return Promise.resolve(release);
  });
  signer.mockImplementationOnce(async () => {
    throw new Error('Ledger device not connected');
  });
  const controller = new TransactionAuthController();
  void controller.initializeSigningFlow(request());
  await flush();

  // The retry's own flow start reached ready and released its hold while the
  // retry preparation's start was still pending.
  expect(signer).toHaveBeenCalledTimes(2);
  expect(controller.getState().ledgerStatus).toBe('ready');
  expect(releases).toHaveLength(3);
  expect(releases[0]).toHaveBeenCalledTimes(1);
  expect(releases[2]).toHaveBeenCalledTimes(1);
  expect(releases[1]).not.toHaveBeenCalled();

  settleRetryStart();
  await flush();

  expect(releases[1]).toHaveBeenCalledTimes(1);
  for (const hold of releases) {
    expect(hold).toHaveBeenCalledTimes(1);
  }
  release?.();
  await flush();
  controller.cleanup();
  for (const hold of releases) {
    expect(hold).toHaveBeenCalledTimes(1);
  }
});

describe('Ledger already connected when signing starts', () => {
  it.each([
    [
      'Device locked',
      'device_locked',
      'Please unlock your Ledger device and try again',
    ],
    [
      'Algorand app is not open',
      'app_required',
      'Please open the Algorand app on your Ledger device',
    ],
  ])('recovers from %s without reconnecting', async (message, status, text) => {
    (ledgerAlgorandService.verifyApp as jest.Mock).mockRejectedValueOnce(
      new Error(message)
    );
    // Keep the signer from advancing the status to waiting_confirmation.
    signer.mockResolvedValueOnce(undefined);
    const controller = new TransactionAuthController();
    await controller.initializeSigningFlow(request());

    expect(controller.getState()).toMatchObject({
      ledgerDevice: DEVICE,
      ledgerStatus: status,
      ledgerError: text,
    });
    expect(transport.connect).not.toHaveBeenCalled();
    expect(ledgerAlgorandService.verifyApp).toHaveBeenCalledTimes(1);

    jest.advanceTimersToNextTimer();
    await flush();

    expect(ledgerAlgorandService.verifyApp).toHaveBeenCalledTimes(2);
    expect(controller.getState()).toMatchObject({
      ledgerStatus: 'ready',
      ledgerError: null,
    });
    expect(transport.connect).not.toHaveBeenCalled();
    controller.cleanup();
  });

  it('keeps the device locked when recovery overlaps a device update check', async () => {
    let rejectCheck!: (error: Error) => void;
    (ledgerAlgorandService.verifyApp as jest.Mock)
      .mockRejectedValueOnce(new Error('Device locked'))
      .mockReturnValueOnce(
        new Promise<void>((_, reject) => {
          rejectCheck = reject;
        })
      );
    const controller = new TransactionAuthController();
    await controller.initializeSigningFlow(request());
    expect(controller.getState().ledgerStatus).toBe('device_locked');
    expect(ledgerAlgorandService.verifyApp).toHaveBeenCalledTimes(1);

    emit('deviceUpdated', DEVICE);
    await flush();
    expect(ledgerAlgorandService.verifyApp).toHaveBeenCalledTimes(2);

    jest.advanceTimersByTime(1000);
    await flush();
    expect(controller.getState().ledgerStatus).toBe('device_locked');
    expect(signer).not.toHaveBeenCalled();
    expect(ledgerAlgorandService.verifyApp).toHaveBeenCalledTimes(2);

    rejectCheck(new Error('Device locked'));
    await flush();
    expect(controller.getState().ledgerStatus).toBe('device_locked');
    expect(signer).not.toHaveBeenCalled();
    controller.cleanup();
  });

  it('stays idle without scheduling recovery if canceled during the first check', async () => {
    let rejectCheck!: (error: Error) => void;
    (ledgerAlgorandService.verifyApp as jest.Mock).mockReturnValueOnce(
      new Promise<void>((_, reject) => {
        rejectCheck = reject;
      })
    );
    const controller = new TransactionAuthController();
    const flow = controller.initializeSigningFlow(request());
    await flush();
    expect(ledgerAlgorandService.verifyApp).toHaveBeenCalledTimes(1);

    controller.cancel({ byUser: true });
    controller.resetAfterDismiss();
    rejectCheck(new Error('Device locked'));
    await flow;

    expect(controller.getState()).toMatchObject({
      state: 'idle',
      ledgerStatus: 'idle',
      ledgerError: null,
    });
    expect(jest.getTimerCount()).toBe(0);
    expect(signer).not.toHaveBeenCalled();
    controller.cleanup();
  });
});

// The device is known but not connected, so initializeLedgerFlow reaches its
// connect() call. A user cancel while that connect is pending ends the flow: the
// connect's 'Connection cancelled' rejection must not reconnect the device or
// put the cancelled flow back to 'authenticating'. The modal's cancel calls
// cancel() and then resetAfterDismiss() in the same tick, so the tests do too.
describe('ledger connect cancelled', () => {
  const OFFLINE = { ...DEVICE, connected: false };

  beforeEach(() => {
    transport.getDevices.mockReturnValue([OFFLINE]);
    transport.getConnectedDevice.mockReturnValue(null);
    transport.connect.mockReset();
  });

  /** What the modal does when the user taps Cancel. */
  const userCancelsAndDismisses = (controller: TransactionAuthController) => {
    controller.cancel({ byUser: true });
    controller.resetAfterDismiss();
  };

  /** A connect() that stays pending until the test settles it. */
  const pendingConnect = () => {
    const handle: {
      resolve: (value?: unknown) => void;
      reject: (error: Error) => void;
    } = { resolve: () => {}, reject: () => {} };
    transport.connect.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          handle.resolve = resolve;
          handle.reject = reject;
        })
    );
    return handle;
  };

  it('by the user and dismissed does not retry the connect or reopen the flow', async () => {
    const connect = pendingConnect();
    const controller = new TransactionAuthController();
    void controller.initializeSigningFlow(request());
    await flush();
    expect(transport.connect).toHaveBeenCalledTimes(1);
    expect(controller.getState()).toMatchObject({
      state: 'authenticating',
      ledgerStatus: 'connecting',
    });

    const { signal } = transport.connect.mock.calls[0][1] as {
      signal: AbortSignal;
    };
    expect(signal.aborted).toBe(false);
    userCancelsAndDismisses(controller);
    expect(signal.aborted).toBe(true);
    connect.reject(new Error('Connection cancelled'));
    await flush();

    expect(transport.connect).toHaveBeenCalledTimes(1);
    expect(controller.getState()).toMatchObject({
      state: 'idle',
      ledgerStatus: 'idle',
      ledgerError: null,
    });
    expect(signer).not.toHaveBeenCalled();
    controller.cleanup();
  });

  it('by the user while the retry connect is pending does not adopt the device it connects', async () => {
    transport.connect.mockRejectedValueOnce(new Error('Connection cancelled'));
    const retry = pendingConnect();
    const controller = new TransactionAuthController();
    void controller.initializeSigningFlow(request());
    await flush();
    expect(transport.connect).toHaveBeenCalledTimes(2);

    userCancelsAndDismisses(controller);
    // The retry lands after the cancel with the device connected.
    transport.getConnectedDevice.mockReturnValue(DEVICE);
    retry.resolve({});
    await flush();

    expect(ledgerAlgorandService.verifyApp).not.toHaveBeenCalled();
    expect(controller.getState().ledgerStatus).not.toBe('ready');
    expect(controller.getState()).toMatchObject({
      state: 'idle',
      ledgerStatus: 'idle',
    });
    expect(signer).not.toHaveBeenCalled();
    controller.cleanup();
  });

  it('by the user while a discovered device connects does not adopt it', async () => {
    // The device is not known yet, so the flow waits for discovery.
    transport.getDevices.mockReturnValue([]);
    const connect = pendingConnect();
    const controller = new TransactionAuthController();
    void controller.initializeSigningFlow(request());
    await flush();
    expect(transport.connect).not.toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({
      state: 'authenticating',
      ledgerStatus: 'searching',
      ledgerDevice: null,
    });

    const discovered = transport.on.mock.calls.find(
      ([event]) => event === 'deviceDiscovered'
    );
    expect(discovered).toBeDefined();
    void (discovered![1] as (info: unknown) => Promise<void>)(OFFLINE);
    await flush();
    expect(transport.connect).toHaveBeenCalledTimes(1);

    userCancelsAndDismisses(controller);
    transport.getConnectedDevice.mockReturnValue(DEVICE);
    connect.resolve({});
    await flush();

    expect(ledgerAlgorandService.verifyApp).not.toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({
      state: 'idle',
      ledgerStatus: 'idle',
    });
    expect(signer).not.toHaveBeenCalled();
    controller.cleanup();
  });

  it('by the user, then a discovered device connect fails, leaves the flow idle', async () => {
    transport.getDevices.mockReturnValue([]);
    const connect = pendingConnect();
    const controller = new TransactionAuthController();
    void controller.initializeSigningFlow(request());
    await flush();

    const discovered = transport.on.mock.calls.find(
      ([event]) => event === 'deviceDiscovered'
    );
    void (discovered![1] as (info: unknown) => Promise<void>)(OFFLINE);
    await flush();
    expect(transport.connect).toHaveBeenCalledTimes(1);

    userCancelsAndDismisses(controller);
    connect.reject(new Error('Device not connected'));
    await flush();

    expect(controller.getState()).toMatchObject({
      state: 'idle',
      ledgerStatus: 'idle',
      ledgerError: null,
    });
    controller.cleanup();
  });

  /** A device verification that stays pending until the test settles it. */
  const pendingVerify = () => {
    let resolve: () => void = () => {};
    (ledgerAlgorandService.verifyApp as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          resolve = r;
        })
    );
    return () => resolve();
  };

  /** No 'ready' and no signing: the cancelled flow stays ended. */
  const expectEndedIdle = (controller: TransactionAuthController) => {
    expect(controller.getState().ledgerStatus).not.toBe('ready');
    expect(controller.getState()).toMatchObject({
      state: 'idle',
      ledgerStatus: 'idle',
    });
    expect(signer).not.toHaveBeenCalled();
  };

  /**
   * A flow whose connect stays pending, then a 'connected' event for a device
   * that turns out to be locked: the flow holds that device in device_locked.
   */
  async function lockedOnConnectedDevice() {
    pendingConnect();
    const controller = new TransactionAuthController();
    void controller.initializeSigningFlow(request());
    await flush();
    transport.getConnectedDevice.mockReturnValue(DEVICE);
    (ledgerAlgorandService.verifyApp as jest.Mock).mockRejectedValueOnce(
      new Error('Device locked')
    );
    emit('connected', DEVICE);
    await flush();
    expect(controller.getState()).toMatchObject({
      ledgerDevice: DEVICE,
      ledgerStatus: 'device_locked',
    });
    return controller;
  }

  it('by the user while the connected device is verified does not mark it ready', async () => {
    const connect = pendingConnect();
    const controller = new TransactionAuthController();
    void controller.initializeSigningFlow(request());
    await flush();
    expect(transport.connect).toHaveBeenCalledTimes(1);

    const verified = pendingVerify();
    transport.getConnectedDevice.mockReturnValue(DEVICE);
    connect.resolve({});
    await flush();
    expect(ledgerAlgorandService.verifyApp).toHaveBeenCalledTimes(1);

    userCancelsAndDismisses(controller);
    verified();
    await flush();

    expectEndedIdle(controller);
    controller.cleanup();
  });

  it('by the user while a connected event is verified does not hand the device to the next flow', async () => {
    pendingConnect();
    const controller = new TransactionAuthController();
    void controller.initializeSigningFlow(request());
    await flush();
    expect(transport.connect).toHaveBeenCalledTimes(1);

    const verified = pendingVerify();
    transport.getConnectedDevice.mockReturnValue(DEVICE);
    emit('connected', DEVICE);
    await flush();
    expect(ledgerAlgorandService.verifyApp).toHaveBeenCalledTimes(1);

    userCancelsAndDismisses(controller);
    // The next flow starts while the device is not connected.
    transport.getConnectedDevice.mockReturnValue(null);
    pendingConnect();
    void controller.initializeSigningFlow(request());
    await flush();
    expect(transport.connect).toHaveBeenCalledTimes(2);
    expect(controller.getState()).toMatchObject({
      state: 'authenticating',
      ledgerStatus: 'connecting',
      ledgerDevice: OFFLINE,
    });

    // The first flow's verification lands during the next flow.
    verified();
    await flush();

    expect(controller.getState()).toMatchObject({
      state: 'authenticating',
      ledgerStatus: 'connecting',
      ledgerDevice: OFFLINE,
    });
    expect(signer).not.toHaveBeenCalled();
    controller.cleanup();
  });

  it('by the user while an updated device is verified does not mark it ready', async () => {
    const controller = await lockedOnConnectedDevice();
    const verified = pendingVerify();
    emit('deviceUpdated', DEVICE);
    await flush();
    expect(ledgerAlgorandService.verifyApp).toHaveBeenCalledTimes(2);

    userCancelsAndDismisses(controller);
    verified();
    await flush();

    expectEndedIdle(controller);
    controller.cleanup();
  });

  it('by the user while auto recovery verifies the device does not mark it ready', async () => {
    const controller = await lockedOnConnectedDevice();
    const verified = pendingVerify();
    // device_locked schedules a recovery check after a second.
    jest.advanceTimersByTime(1000);
    await flush();
    expect(ledgerAlgorandService.verifyApp).toHaveBeenCalledTimes(2);

    userCancelsAndDismisses(controller);
    verified();
    await flush();

    expectEndedIdle(controller);
    controller.cleanup();
  });

  it('by the user while a PIN sign-in verifies the device does not mark it ready', async () => {
    const controller = await lockedOnConnectedDevice();
    (AccountSecureStorage.verifyPin as jest.Mock).mockResolvedValueOnce(true);
    const verified = pendingVerify();
    void controller.authenticateWithPin('1234');
    await flush();
    expect(ledgerAlgorandService.verifyApp).toHaveBeenCalledTimes(2);

    userCancelsAndDismisses(controller);
    verified();
    await flush();

    expectEndedIdle(controller);
    controller.cleanup();
  });

  it('cancelInOneControllerLeavesAnothersConnect', async () => {
    pendingConnect();
    pendingConnect();
    const c1 = new TransactionAuthController();
    const c2 = new TransactionAuthController();
    void c1.initializeSigningFlow(request());
    await flush();
    expect(transport.connect).toHaveBeenCalledTimes(1);
    void c2.initializeSigningFlow(request());
    await flush();
    expect(transport.connect).toHaveBeenCalledTimes(2);
    const signals = transport.connect.mock.calls.map(
      ([, options]) => (options as { signal?: AbortSignal }).signal
    );

    c1.cancel({ byUser: true });

    expect(signals[0]).toBeDefined();
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[1]).toBeDefined();
    expect(signals[1]!.aborted).toBe(false);
    c1.cleanup();
    c2.cleanup();
  });

  it('eachFlowLeaseReleasedOnce', async () => {
    const releases: jest.Mock[] = [];
    transport.startDiscovery.mockImplementation(async () => {
      const release = jest.fn();
      releases.push(release);
      return release;
    });

    // A flow the user cancels while its connect is pending.
    pendingConnect();
    const controller = new TransactionAuthController();
    void controller.initializeSigningFlow(request());
    await flush();
    expect(releases).toHaveLength(1);
    userCancelsAndDismisses(controller);
    await flush();
    expect(releases[0]).toHaveBeenCalledTimes(1);

    // A flow that reaches ready releases its discovery then, and not again
    // when it ends.
    const connect = pendingConnect();
    void controller.initializeSigningFlow(request());
    await flush();
    expect(releases).toHaveLength(2);
    expect(releases[1]).not.toHaveBeenCalled();
    transport.getConnectedDevice.mockReturnValue(DEVICE);
    connect.resolve({});
    await flush();
    expect(signer).toHaveBeenCalledTimes(1);
    expect(releases[1]).toHaveBeenCalledTimes(1);

    controller.cleanup();
    await flush();
    expect(releases).toHaveLength(2);
    for (const release of releases) {
      expect(release).toHaveBeenCalledTimes(1);
    }
  });

  it('aThrowingReleaseDoesNotStopCancel', async () => {
    const throwing = jest.fn(() => {
      throw new Error('unsubscribe failed');
    });
    const other = jest.fn();
    transport.startDiscovery
      .mockResolvedValueOnce(throwing)
      .mockResolvedValueOnce(other);
    pendingConnect();
    const controller = new TransactionAuthController();
    void controller.initializeSigningFlow(request());
    await flush();
    expect(transport.connect).toHaveBeenCalledTimes(1);
    // A second hold for the same flow, as a retry preparation takes.
    await internals(controller).acquireFlowDiscovery();
    const { signal } = transport.connect.mock.calls[0][1] as {
      signal: AbortSignal;
    };

    expect(() => controller.cancel({ byUser: true })).not.toThrow();

    expect(signal.aborted).toBe(true);
    expect(throwing).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
    expect(controller.getState()).toMatchObject({
      state: 'idle',
      isLedgerFlow: false,
    });
    controller.cleanup();
  });

  it('without a user cancel still retries the connect once', async () => {
    transport.connect
      .mockRejectedValueOnce(new Error('Connection cancelled'))
      .mockRejectedValueOnce(new Error('Connection cancelled'));
    const controller = new TransactionAuthController();
    void controller.initializeSigningFlow(request());
    await flush();

    expect(transport.connect).toHaveBeenCalledTimes(2);
    controller.cleanup();
  });
});
