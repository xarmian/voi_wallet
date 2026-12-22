/**
 * What the signer device refuses to sign, whatever the review showed: a request
 * carrying a permanent non-participation key registration is refused whole, and
 * a post-quantum account has no ed25519 key to sign with. Both refusals come
 * before any key is read. The keyreg check and the own-key filter are real here.
 */
import React from 'react';
import { render } from '@testing-library/react-native';
import algosdk from 'algosdk';
import {
  makeAccount,
  paymentTxn,
  SUGGESTED_PARAMS,
} from '@/__tests__/fixtures/algorand';
import { AccountType } from '@/types/wallet';
import type { RemoteSignerRequest } from '@/types/remoteSigner';
import { resetCoverForTests } from '@/utils/lockCover';
import SignatureDisplayScreen from '../SignatureDisplayScreen';

const mockGetPrivateKey = jest.fn();
const mockCreateSuccessResponse = jest.fn(
  (id: string, signedTxns: Uint8Array[]) => ({ id, signedTxns })
);
const mockMarkRequestProcessed = jest.fn();
const mockAccounts: { id: string; address: string; type: AccountType }[] = [];
const mockRouteParams = {
  request: {
    id: 'refusal-request',
    txns: [],
  } as unknown as RemoteSignerRequest,
  pin: '123456',
};

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn(), popToTop: jest.fn() }),
  useRoute: () => ({ params: mockRouteParams }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({ useThemedStyles: () => ({}) }));
jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: jest.fn() }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/remoteSigner', () => ({ AnimatedQRCode: () => null }));
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: (selector: (state: unknown) => unknown) =>
    selector({
      markRequestProcessed: mockMarkRequestProcessed,
      setPendingRequest: jest.fn(),
    }),
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({ wallet: { accounts: mockAccounts } }),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getPrivateKey: (...args: unknown[]) => mockGetPrivateKey(...args),
  },
}));
// Loaded by the own-key filter; neither account type here is probed.
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {},
}));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/secure/falcon/falconReady', () => ({
  whenFalconReady: jest.fn(),
}));
jest.mock('@/services/secure/falcon/falconKeys', () => ({
  deriveFalcon: jest.fn(),
}));
jest.mock('@/services/remoteSigner', () => ({
  RemoteSignerService: {
    createSuccessResponse: (id: string, signedTxns: Uint8Array[]) =>
      mockCreateSuccessResponse(id, signedTxns),
    encodePayload: () => 'payload',
  },
}));

const SIGNER = makeAccount('signature-display-refusals');
const keyreg = (nonParticipation: boolean) =>
  algosdk.makeKeyRegistrationTxnWithSuggestedParamsFromObject({
    sender: SIGNER.addr,
    suggestedParams: SUGGESTED_PARAMS,
    ...(nonParticipation ? { nonParticipation: true as const } : {}),
  });

function arrange(type: AccountType, txns: algosdk.Transaction[]) {
  mockAccounts.splice(0, mockAccounts.length, {
    id: 'signer',
    address: SIGNER.addr,
    type,
  });
  mockRouteParams.request.txns = txns.map((txn, i) => ({
    i,
    s: SIGNER.addr,
    b: Buffer.from(algosdk.encodeUnsignedTransaction(txn)).toString('base64'),
  }));
}

beforeEach(() => {
  resetCoverForTests();
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  // The screen wipes each returned key, so each read needs a fresh copy.
  mockGetPrivateKey.mockImplementation(async () => SIGNER.sk.slice());
});

afterEach(() => jest.restoreAllMocks());

function expectNothingSigned() {
  expect(mockGetPrivateKey).not.toHaveBeenCalled();
  expect(mockCreateSuccessResponse).not.toHaveBeenCalled();
  expect(mockMarkRequestProcessed).not.toHaveBeenCalled();
}

it('refuses the whole request for one permanent non-participation keyreg, before any key read', async () => {
  arrange(AccountType.STANDARD, [
    paymentTxn(SIGNER.addr, { amount: 1 }),
    keyreg(true),
  ]);
  const view = await render(<SignatureDisplayScreen />);
  expect(await view.findByText(/permanently stop the account/)).toBeTruthy();
  expectNothingSigned();
});

it('still signs a plain offline keyreg', async () => {
  arrange(AccountType.STANDARD, [keyreg(false)]);
  const view = await render(<SignatureDisplayScreen />);
  expect(await view.findByText('Transaction Signed')).toBeTruthy();
  expect(mockGetPrivateKey).toHaveBeenCalledTimes(1);
  expect(mockCreateSuccessResponse.mock.calls[0][1]).toHaveLength(1);
});

it('refuses a post-quantum account before any key read', async () => {
  arrange(AccountType.FALCON, [paymentTxn(SIGNER.addr, { amount: 1 })]);
  const view = await render(<SignatureDisplayScreen />);
  expect(await view.findByText(/No signing key found/)).toBeTruthy();
  expectNothingSigned();
});
