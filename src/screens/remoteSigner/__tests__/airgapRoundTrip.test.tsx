/**
 * An account rekeyed to an airgap signer signs a whole group by QR code, from
 * the request the wallet shows to the response it accepts. The review screen,
 * the auth controller, the signing route, the batch plan, the ARC-200 builder,
 * the QR payloads, the signer's own signing screen and the response checks are
 * all the real ones, with real keys. Mocked: the node, the backing of the
 * device storage, native modules, and display-only wrappers.
 */
import React from 'react';
import { act, render } from '@testing-library/react-native';

// Two phones: the wallet, and the signer that holds the key. Each has its own
// storage, and `mockPhone` says which one the code is running on.
let mockPhone: 'wallet' | 'signer' = 'wallet';
const mockStores = {
  wallet: { secure: new Map<string, string>(), plain: new Map() },
  signer: { secure: new Map<string, string>(), plain: new Map() },
};
let mockRouteParams: unknown;
let mockModalProps:
  | {
      visible: boolean;
      request: UnifiedTransactionRequest | null;
      controller: TransactionAuthController;
    }
  | undefined;

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (key: string) =>
    mockStores[mockPhone].secure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    mockStores[mockPhone].secure.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    mockStores[mockPhone].secure.delete(key);
  },
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) =>
      mockStores[mockPhone].plain.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      mockStores[mockPhone].plain.set(key, value);
    },
    removeItem: async (key: string) => {
      mockStores[mockPhone].plain.delete(key);
    },
    getAllKeys: async () => [...mockStores[mockPhone].plain.keys()],
    multiGet: async (keys: string[]) =>
      keys.map((key) => [key, mockStores[mockPhone].plain.get(key) ?? null]),
    multiRemove: async (keys: string[]) =>
      keys.forEach((key) => mockStores[mockPhone].plain.delete(key)),
  },
}));
jest.mock('expo-crypto', () => {
  const node = jest.requireActual('crypto');
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    CryptoEncoding: { HEX: 'hex' },
    randomUUID: () => node.randomUUID(),
    getRandomBytes: (n: number) => Uint8Array.from(node.randomBytes(n)),
    getRandomBytesAsync: async (n: number) =>
      Uint8Array.from(node.randomBytes(n)),
    digestStringAsync: async (_algorithm: string, input: string) =>
      node.createHash('sha256').update(input).digest('hex'),
  };
});
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: async () => true,
  isEnrolledAsync: async () => true,
  supportedAuthenticationTypesAsync: async () => [],
  AuthenticationType: { FACIAL_RECOGNITION: 2 },
}));
jest.mock('expo-screen-capture', () => ({
  usePreventScreenCapture: () => {},
  preventScreenCaptureAsync: async () => {},
  allowScreenCaptureAsync: async () => {},
  enableAppSwitcherProtectionAsync: async () => {},
  disableAppSwitcherProtectionAsync: async () => {},
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    on: () => () => {},
    off: () => {},
    getConnectedDevice: () => null,
    getDevices: () => [],
  },
}));
jest.mock('@/services/ledger/algorand', () => ({
  ledgerAlgorandService: {},
  LedgerAlgorandService: {},
}));
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ goBack: jest.fn(), popToTop: jest.fn() }),
  useRoute: () => ({ params: mockRouteParams }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: {
      isLocked: false,
      isAuthenticated: true,
      biometricEnabled: true,
      hasPin: true,
    },
  }),
}));
jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
}));
// The QR code itself: its data, as the other phone's camera reads it.
jest.mock('@/components/remoteSigner', () => ({
  AnimatedQRCode: ({ data }: { data: string }) =>
    require('react').createElement(
      require('react-native').Text,
      { testID: 'qr' },
      data
    ),
}));
// The modal only starts the controller it is given; the test does that.
jest.mock('@/components/UnifiedTransactionAuthModal', () => ({
  __esModule: true,
  default: (props: typeof mockModalProps) => {
    mockModalProps = props;
    return null;
  },
}));

import algosdk from 'algosdk';
import { Buffer } from 'buffer';
import {
  arc200TransferTxn,
  makeAccount,
  paymentTxn,
} from '@/__tests__/fixtures/algorand';
import { activateApproval } from '@/screens/wallet/__tests__/helpers/activateApproval';
import UniversalTransactionSigningScreen from '@/screens/wallet/UniversalTransactionSigningScreen';
import { TransactionAuthController } from '@/services/auth/transactionAuthController';
import { NetworkService } from '@/services/network';
import { chainIdFor, NETWORK_CONFIGURATIONS } from '@/services/network/config';
import { RemoteSignerService } from '@/services/remoteSigner';
import {
  mintReviewAck,
  resetReviewAckForTests,
} from '@/services/remoteSigner/reviewAck';
import { AccountSecureStorage } from '@/services/secure';
import { AppLockSignal } from '@/services/secure/appLockState';
import type { UnifiedTransactionRequest } from '@/services/transactions/unifiedSigner';
import { WalletConnectService } from '@/services/walletconnect';
import { useNetworkStore } from '@/store/networkStore';
import { useWalletStore } from '@/store/walletStore';
import { NetworkId } from '@/types/network';
import type {
  RemoteSignerRequest,
  RemoteSignerResponse,
} from '@/types/remoteSigner';
import { AccountType, type AccountMetadata } from '@/types/wallet';
import { resetCoverForTests } from '@/utils/lockCover';
import SignatureDisplayScreen from '../SignatureDisplayScreen';

const NET = NetworkId.VOI_MAINNET;
const config = NETWORK_CONFIGURATIONS[NET];
const CHAIN = chainIdFor(config);
const TOPIC = 'airgap-round-trip';
const CONTRACT = 4242;

const sender = makeAccount('round-trip-sender');
const airgap = makeAccount('round-trip-airgap');
const receiver = makeAccount('round-trip-receiver');

const suggestedParams = {
  fee: 1000,
  minFee: 1000,
  flatFee: true,
  firstValid: 1,
  lastValid: 1001,
  genesisID: config.genesisId,
  genesisHash: new Uint8Array(Buffer.from(config.genesisHash, 'base64')),
};
const pay = (amount: number) =>
  paymentTxn(sender.addr, {
    receiver: receiver.addr,
    amount,
    suggestedParams,
  });
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

const record = (id: string, address: string, type: AccountType) =>
  ({
    id,
    address,
    type,
    label: id,
    color: '#000000',
    publicKey: '',
    isHidden: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastUsed: '2026-01-01T00:00:00.000Z',
    ...(type === AccountType.REMOTE_SIGNER
      ? { signerDeviceId: 'signer', pairedAt: '2026-01-01T00:00:00.000Z' }
      : {}),
  }) as AccountMetadata;

const wallets = {
  wallet: [
    record('sender', sender.addr, AccountType.STANDARD),
    record('airgap', airgap.addr, AccountType.REMOTE_SIGNER),
  ],
  signer: [record('signer-key', airgap.addr, AccountType.STANDARD)],
};

/** Everything after this runs on that phone, as after picking it up. */
function pickUp(phone: 'wallet' | 'signer') {
  mockPhone = phone;
  AccountSecureStorage.clearPrivateKeyCache();
  useWalletStore.setState({
    wallet: { id: phone, version: '2.0', accounts: wallets[phone] } as never,
  });
}

/** The node: `sender` is rekeyed to the airgap key; everything it is sent. */
const sent: Uint8Array[][] = [];
const answer = <T,>(value: T) => ({ do: async () => value });
const node = {
  accountInformation: (address: string) => {
    const account = answer(
      address === sender.addr
        ? { authAddr: algosdk.decodeAddress(airgap.addr) }
        : {}
    );
    return { ...account, exclude: () => account };
  },
  getTransactionParams: () => answer(suggestedParams),
  simulateTransactions: () =>
    answer({ txnGroups: [{ txnResults: [{ txnResult: {} }] }] }),
  sendRawTransaction: (txns: Uint8Array[]) => {
    sent.push(txns);
    return answer({ txid: 'SENT' });
  },
  status: () => answer({ lastRound: 10n }),
  pendingTransactionInformation: () => answer({ confirmedRound: 11n }),
};

const readKey = jest.spyOn(AccountSecureStorage, 'getPrivateKey');

beforeEach(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  resetCoverForTests();
  resetReviewAckForTests();
  AppLockSignal.setUnlocked(true);
  useNetworkStore.setState({ currentNetwork: NET });
  sent.length = 0;
  mockModalProps = undefined;
  for (const phone of ['wallet', 'signer'] as const) {
    mockStores[phone].secure.clear();
    mockStores[phone].plain.clear();
    mockStores[phone].plain.set(
      'voi_wallet_metadata',
      JSON.stringify({ id: phone, version: '2.0', accounts: wallets[phone] })
    );
  }
  // Each phone holds its own key: the sender's is on the wallet phone, and must
  // not be the one that signs.
  pickUp('signer');
  await AccountSecureStorage.storeAccount(wallets.signer[0], airgap.sk);
  pickUp('wallet');
  await AccountSecureStorage.storeAccount(wallets.wallet[0], sender.sk);
  Object.assign(NetworkService.getInstance(NET), { algodClient: node });
  readKey.mockClear();
});

afterEach(() => AppLockSignal.setUnlocked(false));

/** Shows the request to the signer, signs it there, and scans the answer. */
async function signOnTheOtherPhone(controller: TransactionAuthController) {
  expect(controller.getState().error).toBeNull();
  const shown = RemoteSignerService.encodePayload(
    controller.getRemoteSignerRequest()!
  );

  pickUp('signer');
  const request = RemoteSignerService.decodePayload(
    shown
  ) as RemoteSignerRequest;
  mockRouteParams = { request, reviewAck: mintReviewAck(request) };
  const screen = await render(<SignatureDisplayScreen />);
  const qr = await screen.findByTestId('qr');
  const answered: string = qr.props.children;
  await screen.unmount();

  pickUp('wallet');
  await controller.processRemoteSignerResponse(
    RemoteSignerService.decodePayload(answered) as RemoteSignerResponse
  );
  expect(controller.getState().error).toBeNull();
  expect(controller.getState().state).toBe('completed');
}

/** The one key read in the whole trip is the signer's, once per slot. */
const expectOnlyAirgapKeyRead = (slots: number) =>
  expect(readKey.mock.calls.map(([id]) => id)).toEqual(
    Array(slots).fill('signer-key')
  );

/** Reviews a group, approves it, and starts the controller as the modal does. */
async function reviewAndApprove(
  group: algosdk.Transaction[],
  walletConnect: boolean
) {
  const transactions = group.map((txn) => base64(txn.toByte()));
  const entries = transactions.map((txn) => ({ txn }));
  const params = {
    transactions,
    account: wallets.wallet[0],
    networkId: NET,
    title: 'Review',
    ...(walletConnect
      ? {
          chainId: CHAIN,
          walletConnect: {
            transactions: entries,
            requestKey: `${TOPIC}:1`,
            dapp: { name: 'Example dApp', url: 'https://example.org' },
            binding: {
              topic: TOPIC,
              chainId: CHAIN,
              networkId: NET,
              approvedAccounts: [`${CHAIN}:${sender.addr}`],
            },
          },
        }
      : {}),
  };
  const navigation = {
    canGoBack: () => false,
    navigate: jest.fn(),
    addListener: () => () => {},
  };
  const screen = await render(
    <UniversalTransactionSigningScreen
      navigation={navigation as never}
      route={{ key: 'review', params } as never}
    />
  );
  expect(
    await screen.findAllByText(/Signs with sender .* · Airgap signer \(QR\)/)
  ).toHaveLength(group.length);
  await act(async () => {
    await activateApproval(screen.getByText('Sign with QR code'));
  });
  expect(mockModalProps?.visible).toBe(true);
  const { controller, request } = mockModalProps!;
  await act(async () => controller.initializeSigningFlow(request!));
  // The review stays open under the QR code: leaving it ends the flow.
  return controller;
}

it('an ARC-200 send with its storage payment is signed and submitted', async () => {
  const controller = new TransactionAuthController();
  await controller.initializeSigningFlow({
    type: 'arc200_transfer',
    account: wallets.wallet[0] as never,
    transferParams: {
      from: sender.addr,
      to: receiver.addr,
      amount: 5n,
      assetId: CONTRACT,
      contractId: CONTRACT,
      assetType: 'arc200',
      networkId: NET,
    } as never,
  });
  const built = controller
    .getRemoteSignerRequest()!
    .txns.map(({ b }) =>
      algosdk.decodeUnsignedTransaction(Buffer.from(b, 'base64'))
    );
  expect(built.map((txn) => txn.type)).toEqual(['pay', 'appl']);

  await signOnTheOtherPhone(controller);
  expect(sent).toHaveLength(1);
  expect(sent[0].map(base64)).toEqual(
    built.map((txn) => base64(txn.signTxn(airgap.sk)))
  );
  expectOnlyAirgapKeyRead(2);
});

it('a dApp batch is reviewed, signed and answered in full', async () => {
  Object.assign(WalletConnectService.getInstance(), {
    activeSessions: new Map([
      [
        TOPIC,
        {
          topic: TOPIC,
          expiry: Math.floor(Date.now() / 1000) + 3600,
          namespaces: {
            algorand: { accounts: [`${CHAIN}:${sender.addr}`] },
          },
        },
      ],
    ]),
  });
  const group = algosdk.assignGroupID([pay(1), pay(2), pay(3)]);
  const controller = await reviewAndApprove(group, true);
  await signOnTheOtherPhone(controller);
  expect(controller.getState().result).toEqual({
    success: true,
    signedTransactions: group.map((txn) => base64(txn.signTxn(airgap.sk))),
  });
  expect(sent).toHaveLength(0);
  expectOnlyAirgapKeyRead(3);
});

it('a swap group is reviewed, signed and handed back in full', async () => {
  const group = algosdk.assignGroupID([
    pay(1_000_000),
    arc200TransferTxn(sender.addr, receiver.addr, 5n, { suggestedParams }),
  ]);
  const controller = await reviewAndApprove(group, false);
  await signOnTheOtherPhone(controller);
  expect(controller.getState().result).toEqual({
    success: true,
    signedTransactions: group.map((txn) => base64(txn.signTxn(airgap.sk))),
  });
  expectOnlyAirgapKeyRead(2);
});
