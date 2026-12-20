/**
 * TASK-246 — TokenSelector stale token-list bug.
 *
 * The bug: the token-load effect keyed only on [visible, accountBalance], while
 * loadTokens also reads networkId, excludeTokenId and ownedOnly. Changing any of
 * those config props while the modal stayed open left the previously-built list
 * on screen — the effect never re-fired.
 *
 * The fix adds networkId, excludeTokenId and ownedOnly to the effect deps. This
 * test opens the selector, then changes excludeTokenId while it stays visible and
 * asserts the list rebuilds (the newly-excluded token disappears and the
 * previously-excluded one returns). It fails against the pre-fix dependency array.
 */

import React from 'react';
import { render, waitFor, fireEvent } from '@testing-library/react-native';
import { PeraAssetMetadataService } from '@/services/assetMetadata/pera';
import { NetworkId } from '@/types/network';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

jest.mock('@/components/common/Ionicons', () => {
  const { View } = require('react-native');
  return { Ionicons: ({ name }: { name: string }) => <View testID={name} /> };
});

jest.mock('expo-image', () => {
  const { View } = require('react-native');
  return {
    Image: ({ source }: { source: { uri: string } }) => (
      <View testID={source.uri} />
    ),
  };
});

// Store: one account with a VOI balance so accountBalance is truthy and the
// load path uses the store balance (no NetworkService round-trip).
const mockState = {
  wallet: { accounts: [{ id: 'acc1', address: 'ADDR1' }] },
  accountStates: {
    acc1: {
      balance: {
        amount: 1000000,
        assets: [
          {
            assetId: 2320775407,
            amount: 7000000,
            decimals: 6,
            assetType: 'asa',
          },
        ],
      },
    },
  },
};
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (s: unknown) => unknown) => selector(mockState),
}));

jest.mock('@/services/network', () => ({
  NetworkService: { getInstance: () => ({ getAccountBalance: jest.fn() }) },
}));

const TOKENS = [
  { id: 1, symbol: 'AAA', name: 'Token A', decimals: 6, verified: true },
  { id: 2, symbol: 'BBB', name: 'Token B', decimals: 6 },
  { id: 3, symbol: 'CCC', name: 'Token C', decimals: 6 },
  { id: 2320775407, symbol: 'VOI', name: 'aVOI', decimals: 6 },
];
jest.mock('@/services/swap', () => ({
  SwapService: {
    getProvider: (id: NetworkId) => ({
      getTokens: async () =>
        id === require('@/types/network').NetworkId.ALGORAND_MAINNET
          ? [
              {
                ...TOKENS[0],
                verificationTier: 'verified',
                logoUrl: 'https://tinyman.example/aaa.png',
              },
              { ...TOKENS[2], logoUrl: 'https://tinyman.example/ccc.png' },
            ]
          : TOKENS,
    }),
  },
}));

import { TokenSelector } from '../TokenSelector';

describe('TokenSelector token list (TASK-246)', () => {
  it('rebuilds the list when excludeTokenId changes while the modal stays open', async () => {
    const props = {
      visible: true,
      accountId: 'acc1',
      networkId: NetworkId.VOI_MAINNET,
      onClose: jest.fn(),
      onSelect: jest.fn(),
    };

    const { getByText, queryByText, rerender } = await render(
      <TokenSelector {...props} excludeTokenId={2} />
    );

    // Initially token 2 (BBB) is excluded.
    await waitFor(() => expect(getByText('AAA')).toBeTruthy());
    expect(getByText('CCC')).toBeTruthy();
    expect(queryByText('BBB')).toBeNull();

    // Change the excluded token while the modal stays open.
    await rerender(<TokenSelector {...props} excludeTokenId={1} />);

    // List must rebuild: BBB returns, AAA (now excluded) disappears.
    await waitFor(() => expect(getByText('BBB')).toBeTruthy());
    expect(getByText('CCC')).toBeTruthy();
    expect(queryByText('AAA')).toBeNull();
  });
});

it('uses the ASA balance for token 2320775407 even when its symbol is VOI', async () => {
  const onSelect = jest.fn();
  const view = await render(
    <TokenSelector
      visible
      accountId="acc1"
      networkId={NetworkId.VOI_MAINNET}
      onClose={jest.fn()}
      onSelect={onSelect}
    />
  );
  await waitFor(() => expect(view.getByText('aVOI')).toBeTruthy());
  fireEvent.press(view.getByText('aVOI'));
  expect(onSelect).toHaveBeenCalledWith(
    expect.objectContaining({
      id: 2320775407,
      balance: '7000000',
      balanceFormatted: '7',
    })
  );
});

describe('TokenSelector row metadata', () => {
  const props = {
    visible: true,
    accountId: 'acc1',
    onClose: jest.fn(),
    onSelect: jest.fn(),
  };
  const getDetails = jest.spyOn(
    PeraAssetMetadataService.prototype,
    'getAssetDetails'
  );

  beforeEach(() => {
    getDetails.mockResolvedValue(null);
  });

  afterAll(() => getDetails.mockRestore());

  it('uses the Pera logo and suspicious badge for a token without a list tier', async () => {
    const logoUrl = 'https://pera.example/logo.png';
    getDetails.mockImplementation(async (id) =>
      id === 3 ? { tier: 'suspicious', logoUrl } : null
    );
    const view = await render(
      <TokenSelector {...props} networkId={NetworkId.ALGORAND_MAINNET} />
    );
    expect(await view.findByTestId('pera-badge-suspicious')).toBeTruthy();
    expect(view.getByTestId(logoUrl)).toBeTruthy();
    expect(view.queryByTestId('https://tinyman.example/ccc.png')).toBeNull();
  });

  it('keeps the Tinyman logo and list tier when Pera has no details', async () => {
    const view = await render(
      <TokenSelector {...props} networkId={NetworkId.ALGORAND_MAINNET} />
    );
    expect(await view.findByTestId('pera-badge-verified')).toBeTruthy();
    expect(getDetails).toHaveBeenCalledWith(1);
    expect(view.getByTestId('https://tinyman.example/aaa.png')).toBeTruthy();
    expect(view.getByTestId('pera-attribution')).toBeTruthy();
    await view.rerender(
      <TokenSelector {...props} networkId={NetworkId.VOI_MAINNET} />
    );
    expect(await view.findByText('BBB')).toBeTruthy();
    expect(view.queryByTestId('pera-attribution')).toBeNull();
  });

  it('hides the list badge and check when Pera reports unverified', async () => {
    getDetails.mockResolvedValue({ tier: 'unverified' });
    const view = await render(
      <TokenSelector {...props} networkId={NetworkId.ALGORAND_MAINNET} />
    );
    expect(await view.findByText('AAA')).toBeTruthy();
    await waitFor(() => expect(view.queryByTestId(/pera-badge-/)).toBeNull());
    expect(view.queryByTestId('checkmark-circle')).toBeNull();
  });

  it('keeps the Voi verification check without requesting Pera details', async () => {
    const view = await render(
      <TokenSelector {...props} networkId={NetworkId.VOI_MAINNET} />
    );
    expect(await view.findByTestId('checkmark-circle')).toBeTruthy();
    expect(view.queryByTestId(/pera-badge-/)).toBeNull();
    expect(getDetails).not.toHaveBeenCalled();
  });
});
