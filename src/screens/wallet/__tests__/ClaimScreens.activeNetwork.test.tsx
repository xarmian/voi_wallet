/**
 * Claims are on the network with the claims capability, and that network must
 * be active: the screens check it before handing the group to signing and
 * again right before their own submit. A switch in between ends the claim
 * with the network-changed text; nothing is submitted and the group is not
 * sent to recovery.
 */
import React from 'react';
import {
  Alert,
  Text as MockText,
  TouchableOpacity as MockTouchableOpacity,
  View as MockView,
  ScrollView as MockScrollView,
} from 'react-native';
import { render, fireEvent, act } from '@testing-library/react-native';
import algosdk from 'algosdk';
import { makeAddress, SUGGESTED_PARAMS } from '@/__tests__/fixtures/algorand';
import { Arc200TransactionService as Arc } from '@/services/transactions/arc200';
import { getNavigationCallbacks } from '@/services/navigation/callbackRegistry';
import { NetworkService } from '@/services/network';
const networkService = NetworkService.getInstance();
import { AppLockSignal } from '@/services/secure/appLockState';
import { lapseEpoch } from '@/services/auth/flowLapse';
import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import { networkWithCapability } from '@/services/network/config';
import Claim from '../ClaimTokenScreen';
import All from '../ClaimAllConfirmationScreen';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/services/network', () => ({
  networkService: {
    submitTransaction: jest.fn(),
  },
  NetworkService: {
    getInstance: () => require('@/services/network').networkService,
  },
}));
jest.mock('@/services/secure/keyManager', () => ({ SecureKeyManager: {} }));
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
const mockReplace = jest.fn();
const mockGoBack = jest.fn();
const mockDispatch = jest.fn();
const mockAccount = { id: 'a', address: makeAddress(1) };
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: mockParams }),
  useNavigation: () => ({
    navigate: mockNavigate,
    replace: mockReplace,
    goBack: mockGoBack,
    dispatch: mockDispatch,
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

const submit = networkService.submitTransaction as jest.Mock;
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

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';
const CHANGED = 'The network changed to Algorand. Nothing was signed or sent.';
let mockActive = VOI;

let alert: jest.SpyInstance;
beforeEach(() => {
  mockActive = VOI;
  setActiveNetworkResolver(() => mockActive);
  AppLockSignal.setUnlocked(true);
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  submit.mockReset().mockResolvedValue({ txId: 'TX', confirmed: true });
  mockNavigate.mockClear();
  mockDispatch.mockClear();
  mockGoBack.mockClear();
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
afterEach(() => {
  AppLockSignal.setUnlocked(false);
  setActiveNetworkResolver(() => VOI);
  jest.restoreAllMocks();
});

const screens = [
  ['claim', Claim, 'Claim Tokens'],
  ['all', All, 'Claim 1 Token'],
] as const;

async function shown(Screen: (typeof screens)[number][1]) {
  const view = await render(<Screen />);
  await view.findByText(`${(Arc.groupCost(group()) / 1e6).toFixed(6)} VOI`);
  return view;
}
const builds = () =>
  (Arc.buildArc200TransferFromGroup as jest.Mock).mock.calls.length +
  (Arc.buildBatchClaimTransactionGroup as jest.Mock).mock.calls.length;

describe.each(screens)('%s', (_name, Screen, label) => {
  it('signs on the network with the claims capability', async () => {
    const view = await shown(Screen);
    await act(async () => {
      await fireEvent.press(view.getByText(label));
    });
    const [, params] = mockNavigate.mock.calls.at(-1)!;
    expect(params.networkId).toBe(networkWithCapability('claims'));
    await view.unmount();
  });

  it('does not open signing while another network is active', async () => {
    const view = await shown(Screen);
    mockActive = ALGO;
    await act(async () => {
      await fireEvent.press(view.getByText(label));
    });
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Claim Failed', CHANGED);
    await view.unmount();
  });

  it('a switch after signing withholds the submit, without recovery', async () => {
    const view = await shown(Screen);
    await act(async () => {
      await fireEvent.press(view.getByText(label));
    });
    const callbackId = mockNavigate.mock.calls.at(-1)![1].callbackId;
    const onSuccess = getNavigationCallbacks(callbackId)!.onSuccess!;
    const buildsBefore = builds();
    mockActive = ALGO;
    await act(async () => {
      await onSuccess({
        signedTransactions: ['AQ=='],
        lapseEpoch: lapseEpoch(),
      });
    });
    expect(submit).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][1]).toBe(CHANGED);
    expect(builds()).toBe(buildsBefore);
    expect(mockDispatch).not.toHaveBeenCalled();
    expect(mockGoBack).not.toHaveBeenCalled();

    // The latch stays open: back on the claims network, the claim submits.
    mockActive = VOI;
    await act(async () => {
      await onSuccess({
        signedTransactions: ['AQ=='],
        lapseEpoch: lapseEpoch(),
      });
    });
    expect(submit).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});
