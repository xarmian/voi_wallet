/**
 * Finding accounts rekeyed to a Ledger searches the networks the person can
 * use (a test network only while "Show test networks" is on), and the summary
 * names each searched network from its configuration.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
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
jest.mock('@/components/common/GlassSurface', () => {
  const { View } = require('react-native');
  return { GlassSurface: View };
});
jest.mock('../AuthAccountPreview', () => () => null);

import AuthAccountDiscovery from '../AuthAccountDiscovery';

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';
const TESTNET = 'algorand-testnet';
const LEDGER = [{ address: 'LEDGERADDR' }] as never;
const found = (networkId: string, address: string) => ({
  address,
  authAddress: 'LEDGERADDR',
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

describe('nothing found while a search failed', () => {
  const failed = (networkId: string, ledgerAddress = 'LEDGERADDR') => ({
    networkId,
    ledgerAddress,
    error: 'HTTP 503',
  });
  const nothing = (...errors: unknown[]) => ({
    authAccounts: [],
    totalFound: 0,
    byNetwork: {},
    errors: errors.length ? errors : undefined,
  });

  it('names the networks and says accounts may be missing', async () => {
    mockDiscover.mockResolvedValue(
      nothing(failed(ALGO), failed(VOI), failed(VOI, 'OTHER'))
    );
    const onSkip = jest.fn();
    const view = await render(
      <AuthAccountDiscovery ledgerAccounts={LEDGER} onSkip={onSkip} />
    );
    await waitFor(() =>
      expect(summary()?.slice(0, 2)).toEqual([
        "Couldn't Search Every Network",
        "Voi Network and Algorand couldn't be searched, so accounts may be missing. Check your connection and try again.",
      ])
    );
    expect(summary()[2].map((b: { text: string }) => b.text)).toEqual([
      'Cancel',
      'Try Again',
    ]);

    expect(view.getByText("Couldn't search every network.")).toBeTruthy();
    expect(view.queryByText(/No .*accounts found/i)).toBeNull();
    expect(view.queryByText(/Found 0/)).toBeNull();
    await fireEvent.press(view.getByText('Continue Anyway'));
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it('Try Again searches again', async () => {
    mockDiscover.mockResolvedValueOnce(nothing(failed(VOI)));
    const view = await render(<AuthAccountDiscovery ledgerAccounts={LEDGER} />);
    await waitFor(() =>
      expect(summary()?.[0]).toBe("Couldn't Search Every Network")
    );
    expect(summary()[1]).toContain("Voi Network couldn't be searched,");

    mockDiscover.mockResolvedValueOnce(nothing());
    await act(async () => summary()[2][1].onPress());
    expect(mockDiscover).toHaveBeenCalledTimes(2);
    expect(summary()[0]).toBe('No Rekeyed Accounts Found');
    expect(view.getByText('Continue - No Rekeyed Accounts Found')).toBeTruthy();
    expect(view.queryByText("Couldn't search every network.")).toBeNull();
  });
});

it('some found while a network failed: the summary says it is incomplete', async () => {
  mockDiscover.mockResolvedValue({
    authAccounts: [found(VOI, 'V1')],
    totalFound: 1,
    byNetwork: { [VOI]: [found(VOI, 'V1')] },
    errors: [{ networkId: ALGO, ledgerAddress: 'LEDGERADDR', error: 'x' }],
  });
  await render(<AuthAccountDiscovery ledgerAccounts={LEDGER} />);
  await waitFor(() =>
    expect(summary()).toEqual([
      'Rekeyed Accounts Found',
      'Found 1 rekeyed account on Voi Network\n\nSome networks could not be searched completely.',
    ])
  );
});
