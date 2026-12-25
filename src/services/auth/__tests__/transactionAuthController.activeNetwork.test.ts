import { NETWORK_CONFIGURATIONS } from '@/services/network/config';
import {
  NetworkChangedError,
  RequestNetworkMissingError,
  setActiveNetworkResolver,
} from '@/services/network/activeNetwork';
// Signing follows the active network. A request for another network does not
// reach authentication; a switch after the flow started stops it before any
// key is read; and a remote signer's response is not submitted after a switch.
// Mocks as in transactionAuthController.biometricGate.test.ts.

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
    getCredentialSource: jest.fn(async () => 'pin'),
    isBiometricEnabled: jest.fn(),
    verifyPin: jest.fn(),
    checkPin: require('@/__tests__/fixtures/checkPinMock').checkPinMock,
    getBiometricSecret: jest.fn(),
    // The stored PIN credential verifies whatever biometric secret a test
    // supplies (the suites that run the real biometric unlock).
    checkBiometricSecretCurrent: jest.fn(async () => 'current'),
    clearPrivateKeyCache: jest.fn(),
  },
}));
jest.mock('@/services/secure/biometricUnlock', () => ({
  unlockVaultWithBiometrics: jest.fn(),
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    getSigningInfo: jest.fn(),
    getLedgerSigningInfo: jest.fn(),
    // An ed25519 signer: the builders resolve the fee scheme from it.
    resolveSigningRoute: jest.fn(async (address: string) => ({
      kind: 'software',
      signingAddress: address,
    })),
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
      getInstance: () => ({
        signTransaction,
        planBatch: (request: unknown) =>
          jest
            .requireActual('@/services/transactions/unifiedSigner')
            .UnifiedTransactionSigner.getInstance()
            .planBatch(request),
      }),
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
      getAccountRekeyInfo: jest.fn(async () => ({
        isRekeyed: true,
        authAddress: 'AUTH-X',
      })),
      submitTransaction: jest.fn(async () => ({
        txId: 'tx',
        confirmed: true,
      })),
    })),
  },
}));
let mockApprovedAccounts: string[] = [];
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
// The dApp transports the production WalletConnect outcome handler answers through.
const mockWcRespond = { v1: jest.fn(), v2: jest.fn() };
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: {
    getInstance: () => ({
      getApprovedAccountsForChain: () => mockApprovedAccounts,
      respondToRequest: (...args: unknown[]) => mockWcRespond.v2(...args),
    }),
  },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: {
    getInstance: () => ({
      approveRequest: (...args: unknown[]) => mockWcRespond.v1(...args),
    }),
  },
}));
jest.mock('@/services/transactions', () => ({
  TransactionService: { buildTransaction: jest.fn() },
}));

import * as LocalAuthentication from 'expo-local-authentication';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { unlockVaultWithBiometrics } from '@/services/secure/biometricUnlock';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { UnifiedTransactionSigner } from '@/services/transactions/unifiedSigner';
import { MultiAccountWalletService } from '@/services/wallet';
import { ledgerTransportService } from '@/services/ledger/transport';
import {
  paymentTxn,
  makeAccount,
  SUGGESTED_PARAMS,
} from '@/__tests__/fixtures/algorand';
import { NetworkService } from '@/services/network';
import { getRekeyStateStrict } from '@/store/walletStore';
import { NetworkId } from '@/types/network';
import { AccountType } from '@/types/wallet';
import { TransactionAuthController } from '../transactionAuthController';

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;
const changedTo = (id: string) => new NetworkChangedError(id).message;
const mockSignTransaction = UnifiedTransactionSigner.getInstance()
  .signTransaction as jest.Mock;
const flush = () => new Promise((r) => setTimeout(r, 0));

let active: string;

beforeEach(() => {
  active = VOI;
  setActiveNetworkResolver(() => active);
  const la = LocalAuthentication as jest.Mocked<typeof LocalAuthentication>;
  la.hasHardwareAsync.mockResolvedValue(true);
  la.isEnrolledAsync.mockResolvedValue(true);
  const storage = AccountSecureStorage as jest.Mocked<
    typeof AccountSecureStorage
  >;
  storage.hasPin.mockResolvedValue(true);
  storage.isBiometricEnabled.mockResolvedValue(false);
  storage.verifyPin.mockResolvedValue(true);
  (unlockVaultWithBiometrics as jest.Mock).mockResolvedValue({
    status: 'unlocked',
  });
  (SecureKeyManager.getSigningInfo as jest.Mock).mockResolvedValue({
    canSign: true,
    signingAddress: 'ADDR',
    isRekeyed: false,
  });
  (SecureKeyManager.getLedgerSigningInfo as jest.Mock).mockRejectedValue(
    new Error('not ledger')
  );
  (MultiAccountWalletService.getAllAccounts as jest.Mock).mockResolvedValue([
    { address: 'ADDR', type: 'standard' },
  ]);
  (ledgerTransportService.getConnectedDevice as jest.Mock).mockReturnValue(
    null
  );
  (ledgerTransportService.getDevices as jest.Mock).mockReturnValue([]);
  mockSignTransaction.mockResolvedValue({
    success: true,
    transactionId: 'tx-1',
  });
});

const transfer = (networkId: string) =>
  ({
    type: 'voi_transfer',
    account: { address: 'ADDR', type: AccountType.STANDARD },
    transferParams: { from: 'ADDR', to: 'ADDR', amount: 1, networkId },
  }) as any;

it('a request for a network that is not active ends before authentication', async () => {
  const controller = new TransactionAuthController();
  await controller.initializeSigningFlow(transfer(ALGO));
  await flush();
  expect(controller.getState().state).toBe('error');
  expect(controller.getState().error?.message).toBe(changedTo(VOI));
  expect(SecureKeyManager.getSigningInfo).not.toHaveBeenCalled();
});

it('a switch after the flow started stops signing before any key is read', async () => {
  const controller = new TransactionAuthController();
  await controller.initializeSigningFlow(transfer(VOI));
  await flush();
  expect(controller.getState().state).toBe('authenticating');
  active = ALGO;
  await controller.authenticateWithPin('123456');
  await flush();
  expect(mockSignTransaction).not.toHaveBeenCalled();
  expect(controller.getState().state).toBe('error');
  expect(controller.getState().error?.message).toBe(changedTo(ALGO));
});

it.each(['before the response arrives', 'while the response is verified'])(
  'a switch during the remote signer exchange (%s) stops the submit',
  async (when) => {
    active = ALGO;
    const sender = makeAccount('active-net-sender');
    const auth = makeAccount('active-net-auth');
    const txn = paymentTxn(sender.addr, {
      suggestedParams: {
        ...SUGGESTED_PARAMS,
        genesisHash: new Uint8Array(
          Buffer.from(NETWORK_CONFIGURATIONS[ALGO].genesisHash, 'base64')
        ),
      },
    });
    const { TransactionService } = require('@/services/transactions');
    TransactionService.buildTransaction.mockResolvedValue({ txn });
    (SecureKeyManager.getSigningInfo as jest.Mock).mockResolvedValue({
      signingAddress: auth.addr,
    });
    (MultiAccountWalletService.getAllAccounts as jest.Mock).mockResolvedValue([
      { address: auth.addr, type: AccountType.REMOTE_SIGNER },
    ]);
    (getRekeyStateStrict as jest.Mock).mockResolvedValue({
      isRekeyed: true,
      authAddress: auth.addr,
      canSign: true,
    });
    const controller = new TransactionAuthController();
    await controller.initializeSigningFlow({
      type: 'voi_transfer',
      account: {
        address: sender.addr,
        type: AccountType.REKEYED,
        authAddress: auth.addr,
        canSign: false,
      },
      transferParams: { networkId: ALGO },
    } as any);
    const request = controller.getState().remoteSignerRequest!;
    expect(controller.getState().isRemoteSignerFlow).toBe(true);
    const net = NetworkService.getInstance(request.net as NetworkId);
    (NetworkService.getInstance as jest.Mock).mockReturnValue(net);
    (net.getAccountRekeyInfo as jest.Mock).mockImplementation(async () => {
      // The last await before the submit: the response's signer lookup.
      if (when === 'while the response is verified') active = VOI;
      return { isRekeyed: true, authAddress: auth.addr };
    });
    if (when === 'before the response arrives') active = VOI;
    await controller.processRemoteSignerResponse({
      v: request.v,
      t: 'res',
      id: request.id,
      ts: Date.now(),
      ok: true,
      sigs: [{ i: 0, b: Buffer.from(txn.signTxn(auth.sk)).toString('base64') }],
    });
    expect(net.submitTransaction).not.toHaveBeenCalled();
    expect(controller.getState().state).toBe('error');
    expect(controller.getState().error?.message).toBe(changedTo(VOI));
  }
);

it('a switch while the PIN check is pending stops signing before the signer', async () => {
  const controller = new TransactionAuthController();
  await controller.initializeSigningFlow(transfer(VOI));
  await flush();
  expect(controller.getState().state).toBe('authenticating');
  let releasePin: ((hasPin: boolean) => void) | undefined;
  (AccountSecureStorage.hasPin as jest.Mock).mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        releasePin = resolve;
      })
  );
  const authenticating = controller.authenticateWithPin('123456');
  await flush();
  expect(releasePin).toBeDefined();
  active = ALGO;
  releasePin!(true);
  await authenticating;
  await flush();
  expect(mockSignTransaction).not.toHaveBeenCalled();
  expect(controller.getState().state).toBe('error');
  expect(controller.getState().error?.message).toBe(changedTo(ALGO));
});

it('a Ledger flow: a switch during the confirmation prompt stops signing before the signer', async () => {
  const controller = new TransactionAuthController();
  await controller.initializeSigningFlow(transfer(VOI));
  await flush();
  const internal = controller as any;
  internal.currentState.biometricAvailable = true;
  internal.currentState.isLedgerFlow = true;
  internal.currentState.ledgerStatus = 'ready';
  (LocalAuthentication.authenticateAsync as jest.Mock).mockImplementationOnce(
    async () => {
      active = ALGO;
      return { success: true };
    }
  );
  await controller.authenticateWithBiometrics();
  await flush();
  expect(mockSignTransaction).not.toHaveBeenCalled();
  expect(controller.getState().state).toBe('error');
  expect(controller.getState().error?.message).toBe(changedTo(ALGO));
});

describe('a request that names no network', () => {
  const unnamed = () =>
    ({
      type: 'voi_transfer',
      account: { address: 'ADDR', type: AccountType.STANDARD },
      transferParams: { from: 'ADDR', to: 'ADDR', amount: 1 },
    }) as any;

  it('is refused before authentication: no key, no signer', async () => {
    const controller = new TransactionAuthController();
    await controller.initializeSigningFlow(unnamed());
    await flush();
    expect(controller.getState().state).toBe('error');
    expect(controller.getState().error).toBeInstanceOf(
      RequestNetworkMissingError
    );
    expect(controller.getState().error?.message).toBe(
      'This request names no network. Nothing was signed or sent.'
    );
    expect(SecureKeyManager.getSigningInfo).not.toHaveBeenCalled();
    expect(MultiAccountWalletService.getAllAccounts).not.toHaveBeenCalled();
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  it('is refused at signing too, before any key is read', async () => {
    const controller = new TransactionAuthController();
    const request = transfer(VOI);
    await controller.initializeSigningFlow(request);
    await flush();
    expect(controller.getState().state).toBe('authenticating');
    // The request loses its network after the flow started.
    delete request.transferParams.networkId;
    await controller.authenticateWithPin('123456');
    await flush();
    expect(mockSignTransaction).not.toHaveBeenCalled();
    expect(controller.getState().state).toBe('error');
    expect(controller.getState().error).toBeInstanceOf(
      RequestNetworkMissingError
    );
  });
});
