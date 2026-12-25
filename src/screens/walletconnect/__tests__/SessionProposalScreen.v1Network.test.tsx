/**
 * The network of a v1 connect review: named when the request states one, picked
 * by the person when it states none, and refused when the wallet offers none.
 * Accounts are the ones that can sign on the network shown.
 */
import React from 'react';
import { Alert, AppState, StyleSheet } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react-native';
import { chainIdFor, getNetworkConfig } from '@/services/network/config';
import { HandledStore } from '@/services/walletconnect/handledStore';
import { RequestCoordinator } from '@/services/walletconnect/requestCoordinator';
import { v1ProposalRefFor } from '@/services/walletconnect/requestRefs';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';

const VOI = NetworkId.VOI_MAINNET;
const ALGORAND = NetworkId.ALGORAND_MAINNET;
const chain = (id: string) => chainIdFor(getNetworkConfig(id));

const mockApprove = jest.fn();
const mockSigningInfo = jest.fn();
const mockAccounts = jest.fn();
let mockLocked = false;
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    getSigningInfo: (address: string, network: string) =>
      mockSigningInfo(address, network),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAllAccounts: () => mockAccounts() },
}));
jest.mock('@/services/walletconnect', () => ({
  ...jest.requireActual('@/services/walletconnect/config'),
  WalletConnectUnsupportedChainError: class extends Error {},
  WalletConnectRestartRequiredError: class extends Error {},
  WalletConnectService: { getInstance: () => ({}) },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: {
    getInstance: () => ({ approveSession: mockApprove }),
  },
}));
jest.mock('@/store/experimentalStore', () => ({
  useExperimentalStore: {
    getState: () => ({ allowUnsupportedNetworks: false }),
  },
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/walletconnect/AccountSelectionItem', () => {
  const { Text } = require('react-native');
  return function AccountItem(props: {
    account: { label: string };
    isSelected: boolean;
  }) {
    return (
      <Text>{`${props.account.label}: ${props.isSelected ? 'on' : 'off'}`}</Text>
    );
  };
});
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: jest.requireActual('@/hooks/useThemedStyles')
    .useThemedStyles,
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: {
      isLocked: mockLocked,
      isAuthenticated: !mockLocked,
      biometricEnabled: false,
    },
  }),
}));
jest.mock('@/services/secure/appLockState', () => ({
  AppLockSignal: {
    isUnlocked: () => !mockLocked,
    setUnlocked: () => {},
    subscribe: () => () => {},
  },
}));
jest.mock('@/services/auth/reviewGrant', () => ({
  reviewGrant: {
    subscribe: () => () => {},
    isValid: () => false,
    leave: jest.fn(),
    revoke: jest.fn(),
    touch: jest.fn(),
  },
  walletConnectProposalKey: (topic: string, id: string | number) =>
    JSON.stringify([topic, `proposal-${id}`]),
}));
jest.mock('@/components/walletconnect/LockedRequestGate', () => {
  const { Text } = require('react-native');
  return function Gate({ network }: { network: string }) {
    return <Text>{`Gate: ${network}`}</Text>;
  };
});

import { ConnectReview } from '../SessionProposalScreen';
import type { ReviewBinding } from '@/services/walletconnect/reviewBinding';

const standard = {
  id: 'std',
  address: 'STD',
  label: 'Standard',
  type: AccountType.STANDARD,
} as AccountMetadata;
const rekeyed = {
  id: 'rk',
  address: 'RK',
  label: 'Rekeyed',
  type: AccountType.REKEYED,
} as AccountMetadata;

const CHOOSE = 'Choose a network';
const CHOOSE_BODY =
  "This dApp didn't say which network it uses. Choose the one you use it on. While connected, you can only sign for that network.";
const REQUEST_ID = 4021;
const TOPIC = 'pairing-a';

const rejectProposalV1 = jest.fn(async () => {});
const showResult = jest.fn();
let coordinator: RequestCoordinator;
type View = Awaited<ReturnType<typeof render>>;

const mount = async (sessionRequest: Record<string, unknown>) => {
  const nav = { goBack: jest.fn(), popOrReplace: jest.fn() };
  const binding = {
    nav,
    onLeave: () => () => {},
    showResult,
  } as unknown as ReviewBinding;
  await coordinator.admit(v1ProposalRefFor({ topic: TOPIC, id: REQUEST_ID }));
  const params = {
    proposal: undefined,
    version: 1,
    sessionRequest: {
      topic: TOPIC,
      id: REQUEST_ID,
      peerId: 'peer',
      peerMeta: { name: 'dApp', url: 'https://dapp.example', icons: [] },
      ...sessionRequest,
    },
  };
  const element = () => <ConnectReview params={params} binding={binding} />;
  const view = await render(element());
  await act(async () => {});
  return { view, nav, element };
};
const connect = (view: View) => view.getByRole('button', { name: 'Connect' });
const row = (view: View, name: string) => view.getByRole('radio', { name });
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

beforeEach(async () => {
  await AsyncStorage.clear();
  mockLocked = false;
  const store = new HandledStore();
  coordinator = new RequestCoordinator({
    store,
    transport: {
      rejectRequestV2: async () => {},
      rejectRequestV1: async () => {},
      rejectProposalV2: async () => {},
      rejectProposalV1,
    },
  });
  jest.spyOn(RequestCoordinator, 'getInstance').mockReturnValue(coordinator);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation(() => ({ remove: jest.fn() }));
  mockApprove.mockReset().mockResolvedValue(undefined);
  mockAccounts.mockReset().mockResolvedValue([standard, rekeyed]);
  // The rekeyed account's key is held on Algorand only.
  mockSigningInfo
    .mockReset()
    .mockImplementation(async (address: string, network: string) => ({
      canSign: address === 'STD' || network === ALGORAND,
      scheme: 'ed25519',
    }));
});
afterEach(async () => {
  await cleanup();
  await act(async () => {});
  coordinator.__resetForTests();
  jest.restoreAllMocks();
});

describe('a request that states its network', () => {
  it.each([
    [5656393, 'Voi Network', VOI, ['STD']],
    [416001, 'Algorand Mainnet', ALGORAND, ['STD', 'RK']],
  ])(
    '%s is named, loads its accounts and is approved on it',
    async (chainId, name, network, addresses) => {
      const { view } = await mount({ chainId });
      expect(view.getByText(`Networks: ${name}`)).toBeTruthy();
      expect(view.queryByText(CHOOSE)).toBeNull();
      expect(view.queryByRole('radio')).toBeNull();
      await waitFor(() => expect(connect(view)).toBeEnabled());
      await fireEvent.press(connect(view));
      expect(mockApprove.mock.calls).toEqual([
        [TOPIC, REQUEST_ID, addresses, chain(network)],
      ]);
    }
  );
});

describe('a request that states no network', () => {
  it.each([{ chainId: 4160 }, {}, { chainId: null }])(
    '%j asks for a network and draws no accounts until one is picked',
    async (request) => {
      const { view } = await mount(request);
      expect(view.getByText(CHOOSE)).toBeTruthy();
      expect(view.getByText(CHOOSE_BODY)).toBeTruthy();
      expect(view.queryByText(/^Networks:/)).toBeNull();
      expect(
        view
          .getAllByRole('radio')
          .map((radio) => radio.props.accessibilityState.checked)
      ).toEqual([false, false]);
      expect(row(view, 'Voi Network')).toBeTruthy();
      expect(row(view, 'Algorand Mainnet')).toBeTruthy();
      expect(view.queryByText('Accounts to Connect')).toBeNull();
      expect(connect(view)).toBeDisabled();
      expect(mockSigningInfo).not.toHaveBeenCalled();
      expect(view.queryByLabelText('Checking signing authority')).toBeNull();

      await fireEvent.press(connect(view));
      expect(mockApprove).not.toHaveBeenCalled();
    }
  );

  it('the choice comes before the notice and the permissions', async () => {
    const { view } = await mount({ chainId: 4160 });
    const drawn = JSON.stringify(view.toJSON());
    const places = [
      CHOOSE,
      'Website not verified',
      'Requested Permissions',
    ].map((text) => drawn.indexOf(text));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((x, y) => x - y));
  });

  it('the rows are radios in a radiogroup, at least 44 points high', async () => {
    const { view } = await mount({ chainId: 4160 });
    const group = view.getByLabelText(CHOOSE);
    expect(group.props.accessibilityRole).toBe('radiogroup');
    for (const radio of view.getAllByRole('radio')) {
      const style = StyleSheet.flatten(radio.props.style);
      expect(style.minHeight).toBeGreaterThanOrEqual(44);
      expect(style.height).toBeUndefined();
    }
  });

  it('a pick loads the accounts that can sign there, and is what gets approved', async () => {
    const { view } = await mount({ chainId: 4160 });
    await fireEvent.press(row(view, 'Voi Network'));
    await waitFor(() => expect(connect(view)).toBeEnabled());
    expect(row(view, 'Voi Network')).toBeChecked();
    expect(row(view, 'Algorand Mainnet')).not.toBeChecked();
    expect(view.getByText('Standard: on')).toBeTruthy();
    expect(view.queryByText(/^Rekeyed/)).toBeNull();
    expect(
      new Set(mockSigningInfo.mock.calls.map(([, network]) => network))
    ).toEqual(new Set([VOI]));

    await fireEvent.press(connect(view));
    expect(mockApprove.mock.calls).toEqual([
      [TOPIC, REQUEST_ID, ['STD'], chain(VOI)],
    ]);
  });

  it('changing the pick clears the accounts at once and reloads them', async () => {
    const { view } = await mount({ chainId: 4160 });
    await fireEvent.press(row(view, 'Algorand Mainnet'));
    await waitFor(() => expect(connect(view)).toBeEnabled());
    expect(view.getByText('Rekeyed: on')).toBeTruthy();

    const accounts = deferred<AccountMetadata[]>();
    mockAccounts.mockReturnValueOnce(accounts.promise);
    await fireEvent.press(row(view, 'Voi Network'));
    expect(row(view, 'Voi Network')).toBeChecked();
    expect(view.queryByText(/^Standard/)).toBeNull();
    expect(view.queryByText(/^Rekeyed/)).toBeNull();
    expect(connect(view)).toBeDisabled();

    await act(async () => accounts.resolve([standard, rekeyed]));
    await waitFor(() => expect(connect(view)).toBeEnabled());
    expect(view.getByText('Standard: on')).toBeTruthy();
    expect(view.queryByText(/^Rekeyed/)).toBeNull();
    await fireEvent.press(connect(view));
    expect(mockApprove.mock.calls).toEqual([
      [TOPIC, REQUEST_ID, ['STD'], chain(VOI)],
    ]);
  });

  it('a load for the earlier pick that finishes late is dropped', async () => {
    const { view } = await mount({ chainId: 4160 });
    const algorand = deferred<AccountMetadata[]>();
    const voi = deferred<AccountMetadata[]>();
    mockAccounts
      .mockReturnValueOnce(algorand.promise)
      .mockReturnValueOnce(voi.promise);
    await fireEvent.press(row(view, 'Algorand Mainnet'));
    await waitFor(() => expect(mockAccounts).toHaveBeenCalledTimes(1));
    await fireEvent.press(row(view, 'Voi Network'));
    await waitFor(() => expect(mockAccounts).toHaveBeenCalledTimes(2));

    await act(async () => algorand.resolve([standard, rekeyed]));
    expect(view.queryByText(/^Standard/)).toBeNull();
    expect(view.queryByText(/^Rekeyed/)).toBeNull();
    expect(connect(view)).toBeDisabled();

    await act(async () => voi.resolve([standard, rekeyed]));
    await waitFor(() => expect(connect(view)).toBeEnabled());
    expect(view.queryByText(/^Rekeyed/)).toBeNull();
  });

  it('a Connect tap in the same turn as another pick approves nothing', async () => {
    const { view } = await mount({ chainId: 4160 });
    await fireEvent.press(row(view, 'Algorand Mainnet'));
    await waitFor(() => expect(connect(view)).toBeEnabled());
    const voi = row(view, 'Voi Network');
    const button = connect(view);
    await act(async () => {
      fireEvent.press(voi);
      fireEvent.press(button);
    });
    expect(mockApprove).not.toHaveBeenCalled();
    expect(
      coordinator.isOpen(v1ProposalRefFor({ topic: TOPIC, id: REQUEST_ID }))
    ).toBe(true);
  });

  it('a pick is not changed once Connect is recorded', async () => {
    const { view } = await mount({ chainId: 4160 });
    await fireEvent.press(row(view, 'Voi Network'));
    await waitFor(() => expect(connect(view)).toBeEnabled());
    const answer = deferred<void>();
    mockApprove.mockReturnValue(answer.promise);
    // Not awaited: the tap finishes only once the client has answered.
    await act(async () => {
      fireEvent.press(connect(view));
    });
    await waitFor(() => expect(mockApprove).toHaveBeenCalledTimes(1));
    await fireEvent.press(row(view, 'Algorand Mainnet'));
    expect(row(view, 'Voi Network')).toBeChecked();
    await act(async () => answer.resolve());
  });

  it('keeps the pick when the review comes back after a lock', async () => {
    const { view, element } = await mount({ chainId: 4160 });
    await fireEvent.press(row(view, 'Voi Network'));
    await waitFor(() => expect(connect(view)).toBeEnabled());
    mockLocked = true;
    await view.rerender(element());
    expect(view.queryByRole('radio')).toBeNull();
    mockLocked = false;
    await view.rerender(element());
    expect(row(view, 'Voi Network')).toBeChecked();
    await waitFor(() => expect(connect(view)).toBeEnabled());
    await fireEvent.press(connect(view));
    expect(mockApprove.mock.calls).toEqual([
      [TOPIC, REQUEST_ID, ['STD'], chain(VOI)],
    ]);
  });
});

it('a network picked for one site is not picked for the next with the same request id', async () => {
  const { view, element } = await mount({ chainId: 4160 });
  await fireEvent.press(row(view, 'Voi Network'));
  await waitFor(() => expect(connect(view)).toBeEnabled());
  const first = v1ProposalRefFor({ topic: TOPIC, id: REQUEST_ID });
  await coordinator.settle(first, 'declined');

  await coordinator.admit(
    v1ProposalRefFor({ topic: 'pairing-b', id: REQUEST_ID })
  );
  const { params, binding } = element().props;
  await view.rerender(
    <ConnectReview
      params={{
        ...params,
        sessionRequest: { ...params.sessionRequest, topic: 'pairing-b' },
      }}
      binding={binding}
    />
  );
  expect(row(view, 'Voi Network')).not.toBeChecked();
  expect(row(view, 'Algorand Mainnet')).not.toBeChecked();
  expect(connect(view)).toBeDisabled();
});

describe('a request for a network the wallet does not offer', () => {
  it.each([1, 416002, '4160', 4160.5, -1])(
    '%j is refused once and never reviewed',
    async (chainId) => {
      const { view, nav } = await mount({ chainId });
      await waitFor(() => expect(nav.goBack).toHaveBeenCalledTimes(1));
      expect(rejectProposalV1.mock.calls).toEqual([
        [REQUEST_ID, TOPIC, { code: 5100, message: 'Unsupported chains.' }],
      ]);
      expect(view.queryByText(CHOOSE)).toBeNull();
      expect(view.queryByRole('button', { name: 'Connect' })).toBeNull();
      expect(mockAccounts).not.toHaveBeenCalled();
    }
  );
});

describe('the locked gate', () => {
  it.each([
    [4160, 'Gate: Voi Network or Algorand Mainnet'],
    [5656393, 'Gate: Voi Network'],
    [416001, 'Gate: Algorand Mainnet'],
    [1, 'Gate: Unknown'],
  ])('names the networks of %s', async (chainId, text) => {
    mockLocked = true;
    const { view } = await mount({ chainId });
    expect(view.getByText(text)).toBeTruthy();
    expect(mockAccounts).not.toHaveBeenCalled();
  });
});

it('an answer the client refuses is shown as a failed connection', async () => {
  mockApprove.mockRejectedValue(new Error('Session request is no longer held'));
  const { view, nav } = await mount({ chainId: 416001 });
  await waitFor(() => expect(connect(view)).toBeEnabled());
  await fireEvent.press(connect(view));
  await waitFor(() => expect(nav.goBack).toHaveBeenCalledTimes(1));
  expect(showResult.mock.calls).toEqual([
    [
      "Couldn't connect",
      'The connection could not be completed. Try again in the dApp.',
    ],
  ]);
  // The decline that follows names the same request.
  expect(rejectProposalV1.mock.calls).toEqual([
    [
      REQUEST_ID,
      TOPIC,
      { code: -32001, message: 'Request could not be reviewed.' },
    ],
  ]);
});

it('says the website is not verified, whatever the request claims', async () => {
  const { view } = await mount({
    chainId: 416001,
    verify: { validation: 'VALID', origin: 'https://dapp.example' },
  });
  expect(view.getByText('Website not verified')).toBeTruthy();
  expect(view.queryByText('Domain verified')).toBeNull();
});
