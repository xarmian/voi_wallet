/**
 * Claims are on the network with the claims capability, and that network must
 * be active: the screens check it before handing the group to signing and
 * again right before their own submit. A switch in between ends the claim
 * with the network-changed text; nothing is submitted and the group is not
 * sent to recovery. Opened while another network is active, they offer the
 * switch first.
 */
import { lightTheme } from '@/constants/themes';
import { expectPinnedAction } from '@/__tests__/fixtures/mockKeyboardAwareScrollView';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import React from 'react';
import {
  Alert,
  Text as MockText,
  TouchableOpacity as MockTouchableOpacity,
  View as MockView,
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
import { useNetworkStore } from '@/store/networkStore';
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
    canGoBack: () => true,
    dispatch: mockDispatch,
  }),
  CommonActions: { reset: (state: unknown) => ({ type: 'RESET', state }) },
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockAccount,
}));
// The published network; a switch through the prompt publishes it and makes
// it the active network for signing.
jest.mock('@/store/networkStore', () => {
  const { create } = require('zustand');
  const store = create(() => ({
    currentNetwork: 'voi-mainnet',
    switchNetworkTurn: async (id: string) => {
      require('@/services/network/activeNetwork').setActiveNetworkResolver(
        () => id
      );
      store.setState({ currentNetwork: id });
    },
  }));
  return {
    useNetworkStore: store,
    useCurrentNetwork: () =>
      store((state: { currentNetwork: string }) => state.currentNetwork),
    useCurrentNetworkConfig: () => ({}),
  };
});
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
jest.mock('@/components/common/KeyboardAwareScrollView', () =>
  require('@/__tests__/fixtures/mockKeyboardAwareScrollView')
);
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
  useNetworkStore.setState({ currentNetwork: VOI });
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
  const footerID = Screen === Claim ? 'claim-token-footer' : 'claim-all-footer';

  function deferGroup() {
    const build =
      Screen === Claim
        ? Arc.buildArc200TransferFromGroup
        : Arc.buildBatchClaimTransactionGroup;
    let finish!: (result: ReturnType<typeof group>) => void;
    (build as jest.Mock).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    return () => finish(group());
  }

  it('pins the claim action and blocks repeated presses while the group loads', async () => {
    const finish = deferGroup();
    const view = await render(
      <TabBarInsets bottom={34}>
        <Screen />
      </TabBarInsets>
    );
    const action = () => view.getByText(label);
    const footer = view.getByTestId(footerID);
    expectPinnedAction(view.getByRole('switch'), footer, action(), 32);
    expect(action()).toBeDisabled();
    await fireEvent.press(action());
    await fireEvent.press(action());
    expect(mockNavigate).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(action()).toBeEnabled();
    await fireEvent.press(action());
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith(
      'UniversalTransactionSigning',
      expect.objectContaining({ account: mockAccount })
    );
    expect(submit).not.toHaveBeenCalled();
  });

  it('blocks a second press and duplicate signing callbacks while rebuilding an expired claim', async () => {
    const view = await render(
      <TabBarInsets bottom={34}>
        <Screen />
      </TabBarInsets>
    );
    await view.findByText(`${(Arc.groupCost(group()) / 1e6).toFixed(6)} VOI`);
    const footer = view.getByTestId(footerID);
    expect(footer).toContainElement(view.getByText(label));
    await fireEvent.press(view.getByText(label));
    const success = getNavigationCallbacks(
      mockNavigate.mock.calls[0][1].callbackId
    )!.onSuccess!;
    const signed = { signedTransactions: ['AQ=='], lapseEpoch: lapseEpoch() };
    const finish = deferGroup();
    const { firstValid, lastValid } = group().transactions[0];
    submit.mockRejectedValueOnce(
      new Error(
        `txn dead: round ${lastValid + 1n} outside of ${firstValid}--${lastValid}`
      )
    );
    await act(async () => {
      void success(signed);
    });
    expect(builds()).toBe(2);
    expect(view.getByText(label)).toBeDisabled();
    await fireEvent.press(view.getByText(label));
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    await act(async () => {
      await success(signed);
    });
    expect(submit).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(view.getByText(label)).toBeEnabled();
  });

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

const PROMPT = 'This request is for Voi Network; you are on Algorand.';

// Opened while another network is active (the FAB and the Home banner offer
// claims on every network), a claim screen offers the switch to the claims
// network first instead of failing at Claim with the network-changed text.
describe.each(screens)(
  '%s opened on another network',
  (_name, Screen, label) => {
    beforeEach(() => {
      mockActive = ALGO;
      useNetworkStore.setState({ currentNetwork: ALGO });
    });

    it('shows the switch prompt instead of the claim', async () => {
      const view = await render(<Screen />);
      expect(view.getByText(PROMPT)).toBeTruthy();
      expect(view.getByText('Switch')).toBeTruthy();
      expect(view.queryByText(label)).toBeNull();
      expect(builds()).toBe(0);
      await view.unmount();
    });

    it('Switch makes the claims network active and shows the claim', async () => {
      const view = await render(<Screen />);
      await act(async () => {
        await fireEvent.press(view.getByText('Switch'));
      });
      expect(useNetworkStore.getState().currentNetwork).toBe(
        networkWithCapability('claims')
      );
      await view.findByText(`${(Arc.groupCost(group()) / 1e6).toFixed(6)} VOI`);
      expect(view.queryByText(PROMPT)).toBeNull();
      await act(async () => {
        await fireEvent.press(view.getByText(label));
      });
      expect(mockNavigate).toHaveBeenCalledTimes(1);
      expect(alert).not.toHaveBeenCalled();
      await view.unmount();
    });

    it('Cancel goes back without switching', async () => {
      const view = await render(<Screen />);
      await fireEvent.press(view.getByText('Cancel'));
      expect(mockGoBack).toHaveBeenCalledTimes(1);
      expect(useNetworkStore.getState().currentNetwork).toBe(ALGO);
      await view.unmount();
    });
  }
);

it('reviews grouped totals, recipient, fee and atomic claim before opening signing', async () => {
  mockParams.items = [
    item,
    { ...item, owner: makeAddress(3), amount: '5', ownerBalance: '5' },
  ];
  const view = await shown(All);
  for (const value of [
    'Claiming 2 Tokens',
    'Token',
    'from 2 sources',
    '6',
    'T',
    'Send to myself',
    'Estimated Max Fee',
  ]) {
    expect(view.getByText(value)).toBeVisible();
  }
  const warning =
    'All tokens will be claimed in a single atomic transaction. If any claim fails, the entire transaction will be reverted.';
  expect(view.getByText(warning)).toBeVisible();
  expect(view.queryByText('Recipient Address')).toBeNull();
  const claim = () => view.getByText('Claim 2 Tokens');
  expect(claim()).toBeEnabled();
  await fireEvent(view.getByRole('switch'), 'valueChange', false);
  expect(view.getByText('Recipient Address')).toBeVisible();
  expect(claim()).toBeDisabled();
  await fireEvent.press(claim());
  expect(mockNavigate).not.toHaveBeenCalled();
  await fireEvent(view.getByRole('switch'), 'valueChange', true);
  await view.findByText(`${(Arc.groupCost(group()) / 1e6).toFixed(6)} VOI`);
  expect(claim()).toBeEnabled();
  await fireEvent.press(claim());
  expect(mockNavigate).toHaveBeenCalledWith(
    'UniversalTransactionSigning',
    expect.objectContaining({ account: mockAccount, title: 'Claim 2 Tokens' })
  );
  expect(view.getByText(warning)).toHaveStyle({
    fontSize: lightTheme.typography.body.fontSize,
    color: lightTheme.colors.warning,
  });
});
