/**
 * Finding accounts rekeyed to a Ledger searches the networks the person can
 * use (a test network only while "Show test networks" is on), and the summary
 * names each searched network from its configuration.
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, waitFor } from '@testing-library/react-native';
import { setTestNetworksShownResolver } from '@/services/network/config';

const mockDiscover = jest.fn();
jest.mock('@/services/auth-account-discovery', () => ({
  __esModule: true,
  default: {
    discoverAuthAccounts: (...args: unknown[]) => mockDiscover(...args),
  },
}));
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: object) => unknown) =>
    selector({ refresh: jest.fn(), refreshAllBalances: jest.fn() }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => ({}),
  useThemeColors: () => ({}),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/KeyboardAwareScrollView', () => {
  const { View } = require('react-native');
  return View;
});
jest.mock('../AuthAccountList', () => () => null);
jest.mock('../AuthAccountPreview', () => () => null);

import AuthAccountDiscovery from '../AuthAccountDiscovery';

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';
const TESTNET = 'algorand-testnet';
const LEDGER = [{ address: 'LEDGERADDR' }] as never;
const found = (networkId: string, address: string) => ({
  address,
  networkId,
  existsInWallet: false,
});

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockDiscover.mockReset();
});
afterEach(() => {
  setTestNetworksShownResolver(() => false);
  jest.restoreAllMocks();
});

const searched = () => mockDiscover.mock.calls[0][0].networks;
const summary = () => (Alert.alert as jest.Mock).mock.calls.at(-1);

it('searches the mainnets while test networks are hidden', async () => {
  mockDiscover.mockResolvedValue({
    authAccounts: [],
    totalFound: 0,
    byNetwork: {},
  });
  await render(<AuthAccountDiscovery ledgerAccounts={LEDGER} />);
  await waitFor(() => expect(mockDiscover).toHaveBeenCalledTimes(1));
  expect(searched()).toEqual([VOI, ALGO]);
  await waitFor(() =>
    expect(summary()).toEqual([
      'No Rekeyed Accounts Found',
      'No accounts were found that are rekeyed to your Ledger accounts on Voi Network or Algorand.',
    ])
  );
});

it('searches the test network too once shown, and names each network', async () => {
  setTestNetworksShownResolver(() => true);
  mockDiscover.mockResolvedValue({
    authAccounts: [
      found(ALGO, 'A1'),
      found(TESTNET, 'T1'),
      found(TESTNET, 'T2'),
    ],
    totalFound: 3,
    byNetwork: {
      [ALGO]: [found(ALGO, 'A1')],
      [TESTNET]: [found(TESTNET, 'T1'), found(TESTNET, 'T2')],
    },
  });
  await render(<AuthAccountDiscovery ledgerAccounts={LEDGER} />);
  await waitFor(() => expect(mockDiscover).toHaveBeenCalledTimes(1));
  expect(searched()).toEqual([VOI, ALGO, TESTNET]);
  await waitFor(() =>
    expect(summary()).toEqual([
      'Rekeyed Accounts Found',
      'Found 3 rekeyed accounts:\n• 1 on Algorand\n• 2 on Algorand Testnet',
    ])
  );
});

it('one network with results is named inline', async () => {
  mockDiscover.mockResolvedValue({
    authAccounts: [found(VOI, 'V1')],
    totalFound: 1,
    byNetwork: { [VOI]: [found(VOI, 'V1')] },
  });
  await render(<AuthAccountDiscovery ledgerAccounts={LEDGER} />);
  await waitFor(() =>
    expect(summary()).toEqual([
      'Rekeyed Accounts Found',
      'Found 1 rekeyed account on Voi Network',
    ])
  );
});
