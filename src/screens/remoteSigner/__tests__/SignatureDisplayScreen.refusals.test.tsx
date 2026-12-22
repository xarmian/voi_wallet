/**
 * What the signer device refuses to sign, whatever the review showed: a request
 * carrying a permanent non-participation key registration is refused whole, a
 * post-quantum account has no ed25519 key to sign with, and a request without
 * its own unused ack from the review screen is not signed at all. Every refusal
 * comes before any key is read. The keyreg check, the own-key filter and the
 * ack are real here.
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
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import {
  consumeReviewAck,
  mintReviewAck,
  resetReviewAckForTests,
} from '@/services/remoteSigner/reviewAck';
import SignatureDisplayScreen from '../SignatureDisplayScreen';

const mockGetPrivateKey = jest.fn();
const mockCreateSuccessResponse = jest.fn(
  (id: string, signedTxns: Uint8Array[]) => ({ id, signedTxns })
);
const mockMarkRequestProcessed = jest.fn();
const mockSetPendingRequest = jest.fn();
const mockAccounts: { id: string; address: string; type: AccountType }[] = [];
const mockRouteParams: {
  request: RemoteSignerRequest;
  pin: string;
  reviewAck?: string;
} = {
  request: {
    id: 'refusal-request',
    txns: [],
  } as unknown as RemoteSignerRequest,
  pin: '123456',
};

// The expo-crypto preset mock returns no value.
jest.mock('expo-crypto', () => ({
  randomUUID: () => jest.requireActual('crypto').randomUUID(),
}));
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
      setPendingRequest: mockSetPendingRequest,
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
  mockRouteParams.reviewAck = mintReviewAck(mockRouteParams.request);
}

beforeEach(() => {
  resetCoverForTests();
  resetReviewAckForTests();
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
  expect(mockSetPendingRequest).not.toHaveBeenCalled();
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

describe('without an acknowledgment from the review screen', () => {
  const NOT_APPROVED =
    'This request was not approved on the review screen. Nothing was signed. Go back and review it again.';
  const payment = (amount: number) => paymentTxn(SIGNER.addr, { amount });

  async function expectNotApproved() {
    const view = await render(<SignatureDisplayScreen />);
    expect(await view.findByText(NOT_APPROVED)).toBeTruthy();
    expect(view.getByText('Try Again')).toBeTruthy();
    expect(view.queryByText('Transaction Signed')).toBeNull();
    return view;
  }

  it.each([
    ['no ack', undefined],
    ['a made-up ack', 'made-up'],
  ])('refuses %s', async (_, reviewAck) => {
    arrange(AccountType.STANDARD, [payment(1)]);
    mockRouteParams.reviewAck = reviewAck;
    await expectNotApproved();
    expectNothingSigned();
  });

  it('refuses an ack that was already used', async () => {
    arrange(AccountType.STANDARD, [payment(1)]);
    consumeReviewAck(mockRouteParams.reviewAck, mockRouteParams.request);
    await expectNotApproved();
    expectNothingSigned();
  });

  it('refuses an ack minted for different transactions', async () => {
    arrange(AccountType.STANDARD, [payment(1)]);
    const { request } = mockRouteParams;
    request.txns = [
      {
        ...request.txns[0],
        b: Buffer.from(algosdk.encodeUnsignedTransaction(payment(2))).toString(
          'base64'
        ),
      },
    ];
    await expectNotApproved();
    expectNothingSigned();
  });

  it('refuses an ack minted before the app was locked and unlocked', async () => {
    arrange(AccountType.STANDARD, [payment(1)]);
    setCovered(true);
    setCovered(false);
    await expectNotApproved();
    expectNothingSigned();
  });

  it('refuses a second mount with the same ack after signing, and signs with a new one', async () => {
    arrange(AccountType.STANDARD, [payment(1)]);
    const first = await render(<SignatureDisplayScreen />);
    expect(await first.findByText('Transaction Signed')).toBeTruthy();
    expect(mockGetPrivateKey).toHaveBeenCalledTimes(1);
    await first.unmount();

    const second = await expectNotApproved();
    expect(mockGetPrivateKey).toHaveBeenCalledTimes(1);
    expect(mockCreateSuccessResponse).toHaveBeenCalledTimes(1);
    expect(mockMarkRequestProcessed).toHaveBeenCalledTimes(1);
    expect(mockSetPendingRequest).toHaveBeenCalledTimes(1);
    await second.unmount();

    mockRouteParams.reviewAck = mintReviewAck(mockRouteParams.request);
    const third = await render(<SignatureDisplayScreen />);
    expect(await third.findByText('Transaction Signed')).toBeTruthy();
    expect(mockGetPrivateKey).toHaveBeenCalledTimes(2);
  });
});
