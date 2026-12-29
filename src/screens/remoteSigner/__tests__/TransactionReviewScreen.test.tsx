/**
 * Wiring test for the air-gapped signer's review (TASK-445, folded into
 * TASK-440 #243): the real decoder feeds the shared danger detector and
 * banner, and Sign waits for the acknowledgment. Transactions are real
 * algosdk v3 objects; only the network read, navigation and the auth modal
 * are stubbed.
 */

// Same native-module stubs as the service's decodeTransaction tests.
jest.mock('@ledgerhq/react-native-hw-transport-ble', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('@ledgerhq/react-native-hid', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('@ledgerhq/hw-transport', () => ({
  __esModule: true,
  default: class {},
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
    multiGet: jest.fn(async () => []),
    multiSet: jest.fn(async () => {}),
  },
}));

// The expo-crypto preset mock returns no value.
jest.mock('expo-crypto', () => ({
  randomUUID: () => jest.requireActual('crypto').randomUUID(),
}));

let mockRequest: any;
const mockNavigate = jest.fn();
let mockAuthVisible = false;
let mockAuthSuccess: (pin?: string) => void;
const mockGetAssetInfo = jest.fn();

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate, goBack: jest.fn() }),
  useRoute: () => ({ params: { request: mockRequest } }),
  useFocusEffect: () => {},
}));

jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: (select: (s: any) => unknown) =>
    select({ setPendingRequest: jest.fn() }),
}));

jest.mock('@/components/remoteSigner/SignerAuthModal', () => ({
  __esModule: true,
  default: (props: { visible: boolean; onSuccess: (pin?: string) => void }) => {
    mockAuthVisible = props.visible;
    mockAuthSuccess = props.onSuccess;
    return null;
  },
}));

jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (networkId: string) => ({
      getCachedAssetParams: async () => null,
      getAssetInfo: (assetId: number) => mockGetAssetInfo(networkId, assetId),
    }),
  },
}));

jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => ({}),
}));

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});

import React from 'react';
import { Alert, StyleSheet } from 'react-native';
import { act, render, fireEvent, waitFor } from '@testing-library/react-native';
import algosdk from 'algosdk';
import { Buffer } from 'buffer';

import { lightTheme } from '@/constants/themes';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { describeDanger } from '@/components/transaction/TransactionDangerBanner';
import { NetworkId } from '@/types/network';
import {
  NETWORK_CONFIGURATIONS,
  setCustomNetworks,
  setTestNetworksShownResolver,
} from '@/services/network/config';
import { customConfig } from '@/__tests__/fixtures/customNetwork';
import { useExperimentalStore } from '@/store/experimentalStore';
import {
  consumeReviewAck,
  mintReviewAck,
  resetReviewAckForTests,
} from '@/services/remoteSigner/reviewAck';
import TransactionReviewScreen from '../TransactionReviewScreen';

const VOI = NetworkId.VOI_MAINNET;
const config = NETWORK_CONFIGURATIONS[VOI];
const PARAMS: algosdk.SuggestedParams = {
  fee: 1000,
  firstValid: 1,
  lastValid: 1001,
  genesisID: config.genesisId,
  genesisHash: new Uint8Array(Buffer.from(config.genesisHash, 'base64')),
  flatFee: true,
  minFee: 1000,
};
const b64 = (txn: algosdk.Transaction) =>
  Buffer.from(algosdk.encodeUnsignedTransaction(txn)).toString('base64');

const manager = makeAccount('rs-manager').addr.toString();
const attacker = makeAccount('rs-attacker').addr.toString();
const reserve = makeAccount('rs-reserve').addr.toString();

beforeEach(() => {
  mockAuthVisible = false;
  resetReviewAckForTests();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockGetAssetInfo.mockResolvedValue({
    params: { manager, reserve, freeze: reserve, clawback: reserve },
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

const reconfigRequest = (assetIndex = 4242n) => ({
  txns: [
    {
      b: b64(
        algosdk.makeAssetConfigTxnWithSuggestedParamsFromObject({
          sender: manager,
          assetIndex,
          manager: attacker,
          reserve,
          freeze: reserve,
          clawback: reserve,
          strictEmptyAddressChecking: false,
          suggestedParams: PARAMS,
        })
      ),
    },
  ],
});

// Negative control: at 50993c5 this screen showed no warning for an acfg
// hand-over, and Sign opened the auth modal straight away.
it('lists an asset authority hand-over and gates Sign on the acknowledgment', async () => {
  mockRequest = reconfigRequest();
  const view = await render(<TransactionReviewScreen />);

  expect(
    await view.findByText(
      new RegExp(
        `Transaction 1: ${manager} gives the manager authority of asset #4242 to ${attacker}\\.$`
      )
    )
  ).toBeTruthy();
  expect(mockGetAssetInfo).toHaveBeenCalledWith(VOI, 4242);
  // Unchanged roles are not listed.
  expect(view.queryByText(/reserve authority/)).toBeNull();

  await fireEvent.press(view.getByText(/^Sign/));
  expect(mockAuthVisible).toBe(false);

  await fireEvent.press(
    view.getByLabelText('Acknowledge dangerous transaction warning')
  );
  await fireEvent.press(view.getByText(/^Sign/));
  await waitFor(() => expect(mockAuthVisible).toBe(true));
});

it('shows the delete action on the app card and in full details', async () => {
  const txn = algosdk.makeApplicationDeleteTxnFromObject({
    sender: manager,
    appIndex: 4242n,
    suggestedParams: PARAMS,
  });
  mockRequest = { txns: [{ b: b64(txn) }] };
  const view = await render(<TransactionReviewScreen />);

  expect(view.getByText('Action')).toBeVisible();
  expect(view.getByText('Delete app')).toBeVisible();
  await fireEvent.press(view.getByText('Show Full Details'));
  expect(view.getAllByText('Delete app')).toHaveLength(2);
});

it.each([
  [true, 'Freeze'],
  [false, 'Unfreeze'],
])(
  'shows who and what an asset freeze (frozen: %s) affects on the card and in full details',
  async (frozen, action) => {
    const txn = algosdk.makeAssetFreezeTxnWithSuggestedParamsFromObject({
      sender: manager,
      assetIndex: 4242n,
      freezeTarget: attacker,
      frozen,
      suggestedParams: PARAMS,
    });
    mockRequest = { txns: [{ b: b64(txn) }] };
    const view = await render(<TransactionReviewScreen />);

    expect(view.getByText(`Asset ${action}`)).toBeVisible();
    expect(view.getByText(action)).toBeVisible();
    expect(view.getByText(attacker)).toBeVisible();
    expect(view.getByText('4242')).toBeVisible();
    await fireEvent.press(view.getByText('Show Full Details'));
    expect(view.getAllByText(attacker)).toHaveLength(2);
  }
);

it('marks authority changes unverified when the signer is offline', async () => {
  mockGetAssetInfo.mockRejectedValue(new Error('offline'));
  mockRequest = reconfigRequest();
  const view = await render(<TransactionReviewScreen />);

  await waitFor(() => expect(mockGetAssetInfo).toHaveBeenCalled());
  expect(
    await view.findByText(
      /gives the reserve authority of asset #4242 .*unverified/
    )
  ).toBeTruthy();
});

it('names the full account and explains the chat key change', () => {
  const line = describeDanger({ kind: 'chatKey', sender: manager });
  expect(line).toContain(manager);
  expect(line).toContain('the key others use to send you messages');
});

it('warns about a chat key self-payment', async () => {
  const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: manager,
    receiver: manager,
    amount: 0,
    note: Buffer.from('voi-msg-key:v3:e30='),
    suggestedParams: PARAMS,
  });
  mockRequest = { txns: [{ b: b64(txn) }] };
  const view = await render(<TransactionReviewScreen />);

  expect(
    view.getByText(
      new RegExp(`Transaction 1: CHANGES THE CHAT KEY of ${manager}`)
    )
  ).toBeTruthy();
});

it('shows no banner and does not gate a plain payment', async () => {
  mockRequest = {
    txns: [
      {
        b: b64(
          algosdk.makePaymentTxnWithSuggestedParamsFromObject({
            sender: manager,
            receiver: attacker,
            amount: 1,
            suggestedParams: PARAMS,
          })
        ),
      },
    ],
  };
  const view = await render(<TransactionReviewScreen />);

  expect(view.queryByText(/Dangerous operation/)).toBeNull();
  await fireEvent.press(view.getByText(/^Sign/));
  await waitFor(() => expect(mockAuthVisible).toBe(true));
});

// Codex pass on 8494b2b (HIGH #2): an app call in the request may reconfigure
// the asset through inner transactions, so no role is narrowed away.
it('keeps every authority role, unverified, when the request has an app call', async () => {
  const [reconfig] = reconfigRequest().txns;
  mockRequest = {
    txns: [
      {
        b: b64(
          algosdk.makeApplicationNoOpTxnFromObject({
            sender: manager,
            appIndex: 99n,
            suggestedParams: PARAMS,
          })
        ),
      },
      reconfig,
    ],
  };
  const view = await render(<TransactionReviewScreen />);

  for (const role of ['manager', 'reserve', 'freeze', 'clawback']) {
    expect(
      await view.findByText(
        new RegExp(
          `Transaction 2: .*${role} authority of asset #4242 .*unverified`
        )
      )
    ).toBeTruthy();
  }
});

// A network the person can't use is refused here too, as it is for
// WalletConnect and deep links: with "Show test networks" off, a request for
// Algorand Testnet names it and Sign stays closed.
describe('a transaction for a test network', () => {
  const testnet = NETWORK_CONFIGURATIONS['algorand-testnet' as NetworkId];
  const testnetPayment = () => ({
    txns: [
      {
        b: b64(
          algosdk.makePaymentTxnWithSuggestedParamsFromObject({
            sender: manager,
            receiver: attacker,
            amount: 1,
            suggestedParams: {
              ...PARAMS,
              genesisID: testnet.genesisId,
              genesisHash: new Uint8Array(
                Buffer.from(testnet.genesisHash, 'base64')
              ),
            },
          })
        ),
      },
    ],
  });
  afterEach(() => setTestNetworksShownResolver(() => false));

  it('is refused while test networks are hidden', async () => {
    setTestNetworksShownResolver(() => false);
    mockRequest = testnetPayment();
    const view = await render(<TransactionReviewScreen />);

    expect(
      view.getByText('Enable test networks to sign for Algorand Testnet')
    ).toBeTruthy();
    expect(view.getByLabelText('Sign').props.accessibilityState).toEqual(
      expect.objectContaining({ disabled: true })
    );
    await fireEvent.press(view.getByText(/^Sign/));
    expect(mockAuthVisible).toBe(false);
  });

  it('can be signed while test networks are shown', async () => {
    setTestNetworksShownResolver(() => true);
    mockRequest = testnetPayment();
    const view = await render(<TransactionReviewScreen />);

    expect(view.queryByText(/Enable test networks/)).toBeNull();
    expect(view.getByText('Network: Algorand Testnet')).toBeTruthy();
    await fireEvent.press(view.getByText(/^Sign/));
    await waitFor(() => expect(mockAuthVisible).toBe(true));
  });

  // The person follows the screen's own instruction (Settings > Network >
  // Show test networks) while the review stays mounted: Sign opens.
  it('opens Sign when test networks are turned on after it renders', async () => {
    setTestNetworksShownResolver(
      () => useExperimentalStore.getState().showTestNetworks
    );
    useExperimentalStore.setState({ showTestNetworks: false });
    mockRequest = testnetPayment();
    const view = await render(<TransactionReviewScreen />);

    expect(
      view.getByText('Enable test networks to sign for Algorand Testnet')
    ).toBeTruthy();
    expect(view.getByLabelText('Sign').props.accessibilityState).toEqual(
      expect.objectContaining({ disabled: true })
    );

    await act(async () => {
      useExperimentalStore.getState().setShowTestNetworks(true);
    });

    expect(view.queryByText(/Enable test networks/)).toBeNull();
    expect(view.getByLabelText('Sign').props.accessibilityState).toEqual(
      expect.objectContaining({ disabled: false })
    );
    await fireEvent.press(view.getByText(/^Sign/));
    await waitFor(() => expect(mockAuthVisible).toBe(true));
    useExperimentalStore.setState({ showTestNetworks: false });
  });

  it('is not sent to signing when test networks are turned off during authentication', async () => {
    setTestNetworksShownResolver(
      () => useExperimentalStore.getState().showTestNetworks
    );
    useExperimentalStore.setState({ showTestNetworks: true });
    mockRequest = testnetPayment();
    const view = await render(<TransactionReviewScreen />);
    await fireEvent.press(view.getByText(/^Sign/));
    await waitFor(() => expect(mockAuthVisible).toBe(true));

    // A mint would replace this ack.
    const outstanding = mintReviewAck(mockRequest);
    // The auth modal calls the onSuccess it had when authentication started.
    const authSuccess = mockAuthSuccess;
    await act(async () => {
      useExperimentalStore.getState().setShowTestNetworks(false);
    });
    await act(async () => authSuccess('123456'));

    expect(mockAuthVisible).toBe(false);
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(consumeReviewAck(outstanding, mockRequest)).toBe(true);
    expect(view.getByLabelText('Sign').props.accessibilityState).toEqual(
      expect.objectContaining({ busy: false, disabled: true })
    );
  });
});

it.each([
  ['a PIN', '123456'],
  ['biometrics', undefined],
])(
  'sends an acknowledged request to signing with a usable ack after %s',
  async (_, pin) => {
    mockRequest = { id: 'acknowledged-request', ...reconfigRequest() };
    const view = await render(<TransactionReviewScreen />);
    await fireEvent.press(
      view.getByLabelText('Acknowledge dangerous transaction warning')
    );
    await fireEvent.press(view.getByText(/^Sign/));
    await waitFor(() => expect(mockAuthVisible).toBe(true));
    expect(mockNavigate).not.toHaveBeenCalled();

    await act(async () => mockAuthSuccess(pin));

    expect(mockAuthVisible).toBe(false);
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith('SignatureDisplay', {
      request: mockRequest,
      pin,
      reviewAck: expect.any(String),
    });
    const { reviewAck } = mockNavigate.mock.calls[0][1];
    expect(consumeReviewAck(reviewAck, mockRequest)).toBe(true);
  }
);

describe('when the route is given another request', () => {
  const WARNING = 'Acknowledge dangerous transaction warning';
  const requestA = () => ({ id: 'request-a', ...reconfigRequest() });
  const openAuthForA = async () => {
    mockRequest = requestA();
    const view = await render(<TransactionReviewScreen />);
    await fireEvent.press(view.getByLabelText(WARNING));
    await fireEvent.press(view.getByText(/^Sign/));
    await waitFor(() => expect(mockAuthVisible).toBe(true));
    return view;
  };
  const isTicked = (view: Awaited<ReturnType<typeof render>>) =>
    view.getByLabelText(WARNING).props.accessibilityState.checked;

  it.each([
    ['a different id', 'request-b'],
    ['the same id and different transactions', 'request-a'],
  ])('reviews a request with %s from the start', async (_, id) => {
    const view = await openAuthForA();

    mockRequest = { id, ...reconfigRequest(4343n) };
    await view.rerender(<TransactionReviewScreen />);

    expect(mockAuthVisible).toBe(false);
    expect(await view.findByText(/of asset #4343 /)).toBeTruthy();
    expect(isTicked(view)).toBe(false);
    await fireEvent.press(view.getByText(/^Sign/));
    expect(mockAuthVisible).toBe(false);
    expect(mockNavigate).not.toHaveBeenCalled();

    await fireEvent.press(view.getByLabelText(WARNING));
    await fireEvent.press(view.getByText(/^Sign/));
    await waitFor(() => expect(mockAuthVisible).toBe(true));
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('ignores an authentication started for the earlier request', async () => {
    const view = await openAuthForA();
    const authSuccess = mockAuthSuccess;

    mockRequest = { id: 'request-b', ...reconfigRequest(4343n) };
    await view.rerender(<TransactionReviewScreen />);
    // A mint would replace this ack.
    const outstanding = mintReviewAck(mockRequest);
    await act(async () => authSuccess('123456'));

    expect(mockNavigate).not.toHaveBeenCalled();
    expect(consumeReviewAck(outstanding, mockRequest)).toBe(true);
    expect(view.getByLabelText('Sign').props.accessibilityState).toEqual(
      expect.objectContaining({ busy: false, disabled: true })
    );
  });

  it('ignores an authentication that finishes after the review closed', async () => {
    const view = await openAuthForA();
    const authSuccess = mockAuthSuccess;

    await view.unmount();
    // A mint would replace this ack.
    const outstanding = mintReviewAck(mockRequest);
    await act(async () => authSuccess('123456'));

    expect(mockNavigate).not.toHaveBeenCalled();
    expect(consumeReviewAck(outstanding, mockRequest)).toBe(true);
  });

  it('keeps the acknowledgment for an equal copy of the request', async () => {
    mockRequest = requestA();
    const view = await render(<TransactionReviewScreen />);
    await fireEvent.press(view.getByLabelText(WARNING));

    mockRequest = requestA();
    await view.rerender(<TransactionReviewScreen />);

    expect(isTicked(view)).toBe(true);
  });
});

// The signer signs only for networks it knows. An unknown genesis hash, a
// group spanning networks, or a custom network (which an offline signer can't
// check) keeps Sign closed and says why.
describe('a transaction for a network the signer does not know', () => {
  const payOnGenesis = (genesisHash: string, genesisID = 'unknown-v1') =>
    b64(
      algosdk.makePaymentTxnWithSuggestedParamsFromObject({
        sender: manager,
        receiver: attacker,
        amount: 1,
        suggestedParams: {
          ...PARAMS,
          genesisID,
          genesisHash: new Uint8Array(Buffer.from(genesisHash, 'base64')),
        },
      })
    );
  const REFUSAL =
    "This wallet can't sign for this network: its genesis hash isn't one this wallet knows. Nothing was signed.";
  const expectRefused = async (signLabel = 'Sign') => {
    const view = await render(<TransactionReviewScreen />);
    expect(view.getByText(REFUSAL)).toBeTruthy();
    expect(view.getByLabelText(signLabel).props.accessibilityState).toEqual(
      expect.objectContaining({ disabled: true })
    );
    await fireEvent.press(view.getByText(/^Sign/));
    expect(mockAuthVisible).toBe(false);
  };
  afterEach(() => setCustomNetworks([]));

  it('is refused for an unknown genesis hash', async () => {
    mockRequest = {
      txns: [{ b: payOnGenesis(Buffer.alloc(32, 5).toString('base64')) }],
    };
    await expectRefused();
  });

  it('is refused for a group spanning two networks', async () => {
    const algorand = NETWORK_CONFIGURATIONS[NetworkId.ALGORAND_MAINNET];
    mockRequest = {
      txns: [
        { b: payOnGenesis(config.genesisHash, config.genesisId) },
        { b: payOnGenesis(algorand.genesisHash, algorand.genesisId) },
      ],
    };
    await expectRefused('Sign All 2');
  });

  it('is refused for a custom network installed on this device', async () => {
    const custom = customConfig();
    setCustomNetworks([custom]);
    mockRequest = {
      txns: [{ b: payOnGenesis(custom.genesisHash, custom.genesisId) }],
    };
    await expectRefused();
  });

  it('a Voi transaction stays signable', async () => {
    mockRequest = {
      txns: [{ b: payOnGenesis(config.genesisHash, config.genesisId) }],
    };
    const view = await render(<TransactionReviewScreen />);
    expect(view.queryByText(REFUSAL)).toBeNull();
    expect(view.getByLabelText('Sign').props.accessibilityState).toEqual(
      expect.objectContaining({ disabled: false })
    );
    await fireEvent.press(view.getByText(/^Sign/));
    await waitFor(() => expect(mockAuthVisible).toBe(true));
  });
});

it('calls a request an atomic group only when it is one complete group', async () => {
  const pay = (amount: number) =>
    algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender: manager,
      receiver: reserve,
      amount,
      suggestedParams: PARAMS,
    });
  const requestFor = (txns: algosdk.Transaction[]) => ({
    txns: txns.map((txn) => ({ b: b64(txn) })),
  });

  mockRequest = requestFor([pay(1), pay(2)]);
  const view = await render(<TransactionReviewScreen />);
  expect(view.getByText('2 transactions in this request')).toBeVisible();
  expect(view.queryByText(/^Atomic Group/)).toBeNull();

  const group = algosdk.assignGroupID([pay(1), pay(2), pay(3)]);
  mockRequest = requestFor(group.slice(0, 2));
  await view.rerender(<TransactionReviewScreen />);
  expect(view.getByText('2 transactions in this request')).toBeVisible();
  expect(view.queryByText(/^Atomic Group/)).toBeNull();

  mockRequest = requestFor(algosdk.assignGroupID([pay(1), pay(2)]));
  await view.rerender(<TransactionReviewScreen />);
  expect(view.getByText('Atomic Group: 2 transactions')).toBeVisible();
});

it('keeps the glass review of a grouped payment and app call complete through rejection and signing', async () => {
  const group = algosdk.assignGroupID([
    algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender: manager,
      receiver: reserve,
      amount: 12345678n,
      suggestedParams: PARAMS,
    }),
    algosdk.makeApplicationNoOpTxnFromObject({
      sender: manager,
      appIndex: 123456789n,
      suggestedParams: PARAMS,
    }),
  ]);
  mockRequest = { txns: group.map((txn) => ({ b: b64(txn) })) };
  const screen = await render(<TransactionReviewScreen />);
  for (const text of [
    'Atomic Group: 2 transactions',
    '1 of 2',
    '2 of 2',
    '12.345678',
    `${reserve.slice(0, 6)}...${reserve.slice(-4)}`,
    '123456789',
  ]) {
    expect(screen.getByText(text)).toBeVisible();
  }
  expect(screen.getAllByText('0.001 VOI')).toHaveLength(2);
  await fireEvent.press(screen.getByText('Show Full Details'));
  const summaries = screen
    .getAllByText(/^\d+ of \d+$/)
    .map((index) => index.parent!.parent!.parent!);
  expect(new Set(summaries).size).toBe(mockRequest.txns.length);
  for (const card of summaries) {
    expect(
      card.queryAll(
        (node) =>
          StyleSheet.flatten(node.props.style)?.backgroundColor ===
          lightTheme.glassLevels[2].fill
      )
    ).toHaveLength(1);
  }
  expect(screen.getByText(reserve)).toBeVisible();
  expect(screen.getByText('12345678')).toBeVisible();
  expect(screen.getAllByText('1000')).toHaveLength(2);
  await fireEvent.press(screen.getByText('Reject'));
  expect(Alert.alert).toHaveBeenCalledWith(
    'Reject Transaction?',
    'Are you sure you want to reject this signing request?',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Reject', style: 'destructive', onPress: expect.any(Function) },
    ]
  );
  expect(mockAuthVisible).toBe(false);
  await fireEvent.press(screen.getByLabelText('Sign All 2'));
  expect(mockAuthVisible).toBe(true);
});
