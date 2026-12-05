/**
 * Claims are disabled for a post-quantum-signed account in this version. Both
 * claim screens ask the signer's own route before they build the claim group:
 * a post-quantum signer sees the copy, no group is built and the claim button
 * never reaches signing. An ed25519 account is unchanged.
 */
import React from 'react';
import {
  Text as MockText,
  TouchableOpacity as MockTouchableOpacity,
  View as MockView,
  ScrollView as MockScrollView,
} from 'react-native';
import { render, fireEvent, act } from '@testing-library/react-native';
import algosdk from 'algosdk';
import { makeAddress, SUGGESTED_PARAMS } from '@/__tests__/fixtures/algorand';
import { Arc200TransactionService as Arc } from '@/services/transactions/arc200';
import { POST_QUANTUM_CLAIM_COPY } from '@/services/secure/falcon/postQuantum';
import Claim from '../ClaimTokenScreen';
import All from '../ClaimAllConfirmationScreen';

const mockResolveSigningRoute = jest.fn();

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/services/network', () => ({
  networkService: { submitTransaction: jest.fn() },
  NetworkService: {
    getInstance: () => require('@/services/network').networkService,
  },
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    resolveSigningRoute: (...args: unknown[]) =>
      mockResolveSigningRoute(...args),
  },
}));
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/security/transactionTracker', () => ({
  TransactionTracker: {},
}));

let mockParams: any;
const mockNavigate = jest.fn();
const mockAccount = { id: 'a', address: makeAddress(1) };
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: mockParams }),
  useNavigation: () => ({
    navigate: mockNavigate,
    replace: jest.fn(),
    goBack: jest.fn(),
    dispatch: jest.fn(),
  }),
  CommonActions: { reset: (state: unknown) => ({ type: 'RESET', state }) },
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockAccount,
  useMultiNetworkBalance: () => ({}),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
  useCurrentNetworkConfig: () => ({}),
}));
jest.mock('@/services/auth/transactionAuthController', () => ({
  useTransactionAuthController: () => ({ cleanup: jest.fn() }),
}));
jest.mock('@/components/UnifiedTransactionAuthModal', () => () => null);
jest.mock(
  '@/components/ledger/TransactionVerification',
  () =>
    function MockVerification(p: any) {
      return <MockText>{(p.fee / 1e6).toFixed(6)} VOI</MockText>;
    }
);
jest.mock('@/components/envoi/EnvoiProfileCard', () => () => null);
jest.mock('@/services/envoi', () => ({
  __esModule: true,
  getEnvoi: () => require('@/services/envoi').EnvoiService.forNetwork(),
  EnvoiService: {
    forNetwork: () => ({
      getName: async () => null,
      configureForNetwork: jest.fn(),
    }),
  },
}));
jest.mock('@/components/common/GlassCard', () => ({ GlassCard: MockView }));
jest.mock('@/components/common/GlassButton', () => ({
  GlassButton: (p: any) => (
    <MockTouchableOpacity onPress={p.onPress} disabled={p.disabled}>
      <MockText>{p.label}</MockText>
    </MockTouchableOpacity>
  ),
}));
jest.mock('@/components/common/KeyboardAwareScrollView', () => MockScrollView);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: MockView,
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/account/AccountRecipientModal', () => () => null);
jest.mock('@/services/transactions/arc200', () => {
  const actual = jest.requireActual('@/services/transactions/arc200');
  return {
    Arc200TransactionService: {
      groupCost: actual.Arc200TransactionService.groupCost,
      buildArc200TransferGroup: jest.fn(),
      buildArc200TransferFromGroup: jest.fn(),
      buildBatchClaimTransactionGroup: jest.fn(),
    },
  };
});

const item = {
  contractId: 123,
  owner: makeAddress(2),
  amount: '1',
  ownerBalance: '1',
  tokenDecimals: 0,
  tokenSymbol: 'T',
  tokenName: 'Token',
};
const group = () => {
  const transactions = [
    algosdk.makeApplicationNoOpTxnFromObject({
      sender: mockAccount.address,
      appIndex: 123,
      suggestedParams: SUGGESTED_PARAMS,
    }),
  ];
  algosdk.assignGroupID(transactions);
  return {
    transactions,
    txnBytes: transactions.map(algosdk.encodeUnsignedTransaction),
    needsMbrPayment: false,
  };
};

const screens = [
  ['ClaimTokenScreen', Claim, 'Claim Tokens', 'buildArc200TransferFromGroup'],
  [
    'ClaimAllConfirmationScreen',
    All,
    'Claim 1 Token',
    'buildBatchClaimTransactionGroup',
  ],
] as const;

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  mockNavigate.mockClear();
  mockResolveSigningRoute.mockReset();
  mockParams = {
    claimableItem: item,
    items: [item],
    fromAccount: mockAccount,
    recipient: makeAddress(2),
  };
  (Arc.buildArc200TransferFromGroup as jest.Mock)
    .mockReset()
    .mockResolvedValue(group());
  (Arc.buildBatchClaimTransactionGroup as jest.Mock)
    .mockReset()
    .mockResolvedValue(group());
});
afterEach(() => jest.restoreAllMocks());

describe.each(screens)('%s', (_name, Screen, label, builder) => {
  it('a post-quantum signer sees the copy, no group is built and nothing reaches signing', async () => {
    mockResolveSigningRoute.mockResolvedValue({
      kind: 'falcon',
      signingAccountId: 'pq',
      signingAddress: mockAccount.address,
    });
    const view = await render(<Screen />);
    expect(await view.findByText(POST_QUANTUM_CLAIM_COPY)).toBeTruthy();
    expect(POST_QUANTUM_CLAIM_COPY).toBe(
      "Claims aren't available for post-quantum accounts yet."
    );
    await act(async () => {
      await fireEvent.press(view.getByText(label));
    });
    expect(Arc[builder]).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(mockResolveSigningRoute).toHaveBeenCalledWith(
      mockAccount.address,
      'voi-mainnet'
    );
    await view.unmount();
  });

  it('an ed25519 signer builds the claim and reaches signing', async () => {
    mockResolveSigningRoute.mockResolvedValue({
      kind: 'software',
      signingAddress: mockAccount.address,
    });
    const view = await render(<Screen />);
    await view.findByText(`${(Arc.groupCost(group()) / 1e6).toFixed(6)} VOI`);
    expect(view.queryByText(POST_QUANTUM_CLAIM_COPY)).toBeNull();
    await act(async () => {
      await fireEvent.press(view.getByText(label));
    });
    expect(Arc[builder]).toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith(
      'UniversalTransactionSigning',
      expect.any(Object)
    );
    await view.unmount();
  });
});
