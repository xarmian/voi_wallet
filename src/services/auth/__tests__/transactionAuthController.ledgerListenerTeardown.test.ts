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
    getConnectedDevice: jest.fn(() => null),
    getDevices: jest.fn(() => []),
    connect: jest.fn(),
  },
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
import type { UnifiedTransactionRequest } from '@/services/transactions/unifiedSigner';
import { MultiAccountWalletService } from '@/services/wallet';
import {
  ledgerTransportService,
  type LedgerDeviceInfo,
} from '@/services/ledger/transport';
import { AppLockSignal } from '@/services/secure/appLockState';
import { AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import { TransactionAuthController } from '../transactionAuthController';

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

type Listener = (device: LedgerDeviceInfo) => void;
const listeners = {
  connected: new Set<Listener>(),
  disconnected: new Set<Listener>(),
  deviceDiscovered: new Set<Listener>(),
  deviceUpdated: new Set<Listener>(),
};
type Event = keyof typeof listeners;
const events = Object.keys(listeners) as Event[];
let throwingEvent: Event | undefined;

function listenerCounts() {
  return Object.fromEntries(
    events.map((event) => [event, listeners[event].size])
  );
}

function expectListenerCount(count: number) {
  expect(listenerCounts()).toEqual({
    connected: count,
    disconnected: count,
    deviceDiscovered: count,
    deviceUpdated: count,
  });
}

async function emit(event: Event) {
  const device: LedgerDeviceInfo = {
    id: 'device',
    connected: event !== 'disconnected',
    type: 'ble',
    name: 'Nano',
    lastSeen: new Date().toISOString(),
  };
  const handlers = [...listeners[event]];
  await Promise.all(handlers.map((fn) => fn(device)));
  return handlers.length;
}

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
  for (const event of events) listeners[event].clear();
  throwingEvent = undefined;
  (ledgerTransportService.on as jest.Mock).mockImplementation(
    (event: Event, fn: Listener) => {
      const set = listeners[event];
      set.add(fn);
      return () => {
        if (event === throwingEvent) throw new Error('Unsubscribe failed');
        return set.delete(fn);
      };
    }
  );
});

afterEach(() => {
  AppLockSignal.setUnlocked(false);
  jest.clearAllTimers();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function startFlow(controller = new TransactionAuthController()) {
  await controller.initializeSigningFlow(request());
  expect(controller.getState().ledgerStatus).toBe('searching');
  return controller;
}

describe('Ledger transport listener teardown', () => {
  it('removes all four listeners on cleanup', async () => {
    const controller = await startFlow();
    expectListenerCount(1);

    controller.cleanup();
    expectListenerCount(0);
  });

  it('dispatches no events to a controller after cleanup', async () => {
    const controller = await startFlow();
    controller.cleanup();

    expect(await Promise.all(events.map(emit))).toEqual([0, 0, 0, 0]);
  });

  it('registers one fresh listener per event when the controller is reused', async () => {
    const controller = await startFlow();
    const previous = events.map((event) => [...listeners[event]][0]);
    controller.cleanup();

    await startFlow(controller);
    expectListenerCount(1);
    events.forEach((event, index) => {
      expect(listeners[event].has(previous[index])).toBe(false);
    });
    controller.cleanup();
  });

  it('preserves the other controller’s listeners until its own cleanup', async () => {
    const first = await startFlow();
    const original = events.map((event) => [...listeners[event]]);
    const second = await startFlow();
    expectListenerCount(2);

    second.cleanup();
    expectListenerCount(1);
    expect(events.map((event) => [...listeners[event]])).toEqual(original);

    first.cleanup();
    expectListenerCount(0);
  });

  it('registers no listeners when cleanup runs while discovery is starting', async () => {
    let finishDiscovery: (release: () => void) => void = () => {};
    (ledgerTransportService.startDiscovery as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<() => void>((resolve) => {
          finishDiscovery = resolve;
        })
    );
    const controller = new TransactionAuthController();
    const flow = controller.initializeSigningFlow(request());
    for (
      let i = 0;
      i < 50 &&
      (ledgerTransportService.startDiscovery as jest.Mock).mock.calls.length ===
        0;
      i++
    ) {
      await Promise.resolve();
    }
    expect(ledgerTransportService.startDiscovery).toHaveBeenCalledTimes(1);

    controller.cleanup();
    const release = jest.fn();
    finishDiscovery(release);
    await flow;

    expectListenerCount(0);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('continues removing listeners when one unsubscribe throws', async () => {
    const controller = await startFlow();
    throwingEvent = 'connected';

    expect(() => controller.cleanup()).not.toThrow();
    expect(listenerCounts()).toEqual({
      connected: 1,
      disconnected: 0,
      deviceDiscovered: 0,
      deviceUpdated: 0,
    });
  });
});
