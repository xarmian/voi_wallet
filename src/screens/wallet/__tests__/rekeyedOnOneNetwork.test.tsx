/**
 * Per-network account state, on screen. Account A is rekeyed to the Falcon
 * account F on Algorand and is not rekeyed on Voi:
 * - Algorand active: the list label and Account Info's key row read
 *   "Post-quantum (rekeyed)", and its Voi line reads "Standard".
 * - Voi active: the list label is blank, and the Algorand line reads
 *   "Post-quantum (rekeyed)".
 * - After invalidateRekeyStatus() the label refills; a refill that fails
 *   shows "Rekey status unknown".
 *
 * The rekey status service, its hook, the display status, the refill and the
 * label function are real. Only the chain reads, the stores' wallet data and
 * the screen's chrome are mocked.
 */
import React from 'react';
import { act, render } from '@testing-library/react-native';
import AccountListItem from '@/components/account/AccountListItem';
import AccountInfoScreen from '../AccountInfoScreen';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { networkRekeyStatus } from '@/services/wallet/networkRekeyStatus';
import { invalidateRekeyStatus } from '@/services/wallet/rekeyStatusInvalidation';
import { clearRekeyDisplayStatus } from '@/store/rekeyDisplayStatus';
import { useNetworkStore } from '@/store/networkStore';
import { startRekeyRefill } from '@/store/rekeyRefill';

const ADDR_A = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const ADDR_F = 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF';
const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';

const mockChain: Record<string, object> = {};
const mockFailing = new Set<string>();
const mockAlgodReads: string[] = [];
const mockCreatedAt = jest.fn(
  async (_network: string, _address: string): Promise<number | null> => null
);
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (network: string) => ({
      getAccountRekeyInfo: async () => {
        if (mockFailing.has(network)) throw new Error('node unreachable');
        const { issueRekeyObservation, stampRekeyInfo } = jest.requireActual(
          '@/services/network/rekeyObservation'
        );
        return stampRekeyInfo(
          { ...mockChain[network] },
          issueRekeyObservation()
        );
      },
      getAccountInfo: async () => {
        mockAlgodReads.push(network);
        return { status: 'Offline', round: 1 };
      },
      getAccountCreatedAt: (address: string) => mockCreatedAt(network, address),
    }),
  },
}));
const mockMimirReads: string[] = [];
const mockMimirAccountInfo = jest.fn(async (): Promise<unknown> => ({
  account: { key_type: 'sig' },
}));
jest.mock('@/services/mimir', () => ({
  MimirApiService: {
    forNetwork: (network: string) => ({
      getAccountInfo: async () => {
        mockMimirReads.push(network);
        return mockMimirAccountInfo();
      },
    }),
  },
}));
jest.mock('@/store/networkStore', () => {
  const { create } = require('zustand');
  const { NETWORK_CONFIGURATIONS } = require('@/services/network/config');
  const store = create(() => ({
    currentNetwork: 'algorand-mainnet',
    availableNetworks: ['voi-mainnet', 'algorand-mainnet'],
    networks: NETWORK_CONFIGURATIONS,
  }));
  require('@/services/network/activeNetwork').setActiveNetworkResolver(
    () => store.getState().currentNetwork
  );
  return {
    useNetworkStore: store,
    useCurrentNetwork: () => store((s: any) => s.currentNetwork),
    useCurrentNetworkConfig: () =>
      store((s: any) => s.networks[s.currentNetwork]),
    useAvailableNetworks: () => store((s: any) => s.availableNetworks),
  };
});

const mockAccountA = {
  id: 'a',
  address: ADDR_A,
  label: 'Alpha',
  type: AccountType.STANDARD,
} as AccountMetadata;
const mockAccountF = {
  id: 'f',
  address: ADDR_F,
  label: 'Falcon',
  type: AccountType.FALCON,
} as AccountMetadata;
const mockLoadAccountBalance = jest.fn(async () => {});
// Stable across renders, as the store's hooks are.
const mockEnvoiName = {
  nameInfo: null,
  isLoading: false,
  reload: async () => {},
};
const mockWalletState = () => ({
  wallet: { accounts: [mockAccountA, mockAccountF], activeAccountId: 'a' },
  loadAccountBalance: mockLoadAccountBalance,
});
jest.mock('@/store/walletStore', () => ({
  useWalletStore: Object.assign(
    (selector: (state: unknown) => unknown) => selector(mockWalletState()),
    { getState: () => mockWalletState() }
  ),
  useActiveAccount: () => mockAccountA,
  useAccountEnvoiName: () => mockEnvoiName,
  useActiveAccountBalance: () => ({ balance: undefined, isLoading: false }),
  useAccountBalance: () => ({ balance: undefined, isLoading: false }),
  // Chain state from the balance load has not arrived: labels come from the
  // per-network display status.
  useRekeyState: () => ({ status: 'loading' }),
}));

// Screen chrome and services the labels don't reach.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));
jest.mock('@react-navigation/native', () => ({
  useIsFocused: () => true,
  useRoute: () => ({ params: {} }),
  useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn() }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/services/names', () => ({
  __esModule: true,
  getActiveNameProvider: () => null,
  getNameProvider: () => null,
}));
jest.mock('@/components/envoi/EnvoiProfileCard', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/BlurredContainer', () => ({
  BlurredContainer: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { probeSecretPresenceStrict: jest.fn() },
}));

const SHORT_A = `${ADDR_A.slice(0, 6)}...${ADDR_A.slice(-4)}`;
const listRow = () => (
  <AccountListItem
    account={mockAccountA}
    isActive
    hideBalance
    onSelect={jest.fn()}
  />
);
// The row is named from what it shows: label, type label, address, Active.
const rowWithLabel = (label: string) =>
  [mockAccountA.label, label, SHORT_A, 'Active'].filter(Boolean).join(', ');
const settle = () =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(20);
  });
const activate = (network: string) =>
  act(() => {
    useNetworkStore.setState({ currentNetwork: network });
  });

let stopRefill: () => void;
beforeEach(() => {
  jest.useFakeTimers();
  networkRekeyStatus.invalidate();
  clearRekeyDisplayStatus();
  mockChain[ALGO] = { isRekeyed: true, authAddress: ADDR_F };
  mockChain[VOI] = { isRekeyed: false };
  mockFailing.clear();
  mockAlgodReads.length = 0;
  mockMimirReads.length = 0;
  mockMimirAccountInfo
    .mockReset()
    .mockResolvedValue({ account: { key_type: 'sig' } });
  mockCreatedAt.mockReset().mockResolvedValue(null);
  mockLoadAccountBalance.mockClear();
  useNetworkStore.setState({ currentNetwork: ALGO });
  stopRefill = startRekeyRefill();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  stopRefill();
  networkRekeyStatus.invalidate();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('A is rekeyed to F on Algorand and not on Voi: each network shows its own state', async () => {
  // Algorand active.
  const info = await render(<AccountInfoScreen />);
  await settle();
  expect(info.getByText('Post-quantum (rekeyed)')).toBeTruthy();
  expect(info.getByText('On Voi Network: Standard')).toBeTruthy();
  // Mimir only where the active network has it.
  expect(mockMimirReads).toEqual([]);

  const list = await render(listRow());
  expect(
    list.getByLabelText(rowWithLabel('Post-quantum (rekeyed)'))
  ).toBeTruthy();

  // Voi active.
  await activate(VOI);
  await settle();
  expect(list.getByLabelText(rowWithLabel(''))).toBeTruthy();
  expect(list.queryByText('Post-quantum (rekeyed)')).toBeNull();
  expect(info.getByText('Standard')).toBeTruthy();
  expect(info.getByText('On Algorand: Post-quantum (rekeyed)')).toBeTruthy();
  expect(mockMimirReads).toEqual([VOI]);
  await info.unmount();

  // Back on Algorand, an invalidation clears the labels, and the refill
  // reads them again.
  await activate(ALGO);
  await act(async () => invalidateRekeyStatus());
  expect(list.getByLabelText(rowWithLabel(''))).toBeTruthy();
  await settle();
  expect(
    list.getByLabelText(rowWithLabel('Post-quantum (rekeyed)'))
  ).toBeTruthy();
  expect(mockLoadAccountBalance).toHaveBeenCalledWith('a', true);

  // A refill that fails shows the status is unknown, never a blank.
  mockFailing.add(ALGO);
  await act(async () => invalidateRekeyStatus());
  await settle();
  expect(
    list.getByLabelText(rowWithLabel('Rekey status unknown'))
  ).toBeTruthy();
  expect(list.getByText('Rekey status unknown')).toBeTruthy();
});

it('Account Info reads algod and the age on the active network only', async () => {
  // 2024-01-02T00:00:00Z, read on Algorand.
  const created = Date.UTC(2024, 0, 2);
  jest.setSystemTime(Date.UTC(2024, 0, 12));
  mockCreatedAt.mockImplementation(async (network) =>
    network === ALGO ? created : null
  );
  const info = await render(<AccountInfoScreen />);
  await settle();
  expect(info.getByText('10 days')).toBeTruthy();
  expect(mockCreatedAt.mock.calls).toEqual([[ALGO, ADDR_A]]);
  expect(mockAlgodReads).toEqual([ALGO]);

  // No creation round on Voi's indexer.
  await activate(VOI);
  await settle();
  expect(info.getByText('Unable to determine')).toBeTruthy();
  expect(mockAlgodReads).toEqual([ALGO, VOI]);

  // A failed read is not an age either.
  mockCreatedAt.mockRejectedValue(new Error('indexer down'));
  await activate(ALGO);
  await settle();
  expect(info.getByText('Unable to determine')).toBeTruthy();
  await info.unmount();
});

// A self-controlled account is "Standard" only when Mimir answered: a failed
// or malformed read can't rule out a post-quantum key.
it.each([
  ['fails', () => mockMimirAccountInfo.mockRejectedValue(new Error('down'))],
  ['is malformed', () => mockMimirAccountInfo.mockResolvedValue({})],
])(
  'A on Voi, where the Mimir read %s, is "Unknown: couldn\'t check Voi Network"',
  async (_name, arrange) => {
    arrange();
    useNetworkStore.setState({ currentNetwork: VOI });
    const info = await render(<AccountInfoScreen />);
    await settle();
    expect(mockMimirReads).toEqual([VOI]);
    expect(info.getByText("Unknown: couldn't check Voi Network")).toBeTruthy();
    expect(info.queryByText('Standard')).toBeNull();
    // Rekeyed on Algorand needs no Mimir.
    expect(info.getByText('On Algorand: Post-quantum (rekeyed)')).toBeTruthy();
    await info.unmount();
  }
);
