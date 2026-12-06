// A session proposal can ask for more than one chain, and an account's rekey
// state differs per network: the row shows one label per requested chain,
// each read on that chain's network, never the active network's for all.
import React from 'react';
import { act, render } from '@testing-library/react-native';
import AccountSelectionItem from '../AccountSelectionItem';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import {
  clearRekeyDisplayStatus,
  recordRekeyObservation,
} from '@/store/rekeyDisplayStatus';
import {
  issueRekeyObservation,
  stampRekeyInfo,
} from '@/services/network/rekeyObservation';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
}));
jest.mock('@/services/walletconnect/utils', () => ({
  truncateAddress: (a: string) => a,
}));

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;
const item = (networkIds?: NetworkId[]) => (
  <AccountSelectionItem
    account={
      {
        id: 'a',
        address: 'ADDR',
        type: AccountType.STANDARD,
        label: 'A',
      } as AccountMetadata
    }
    isSelected={false}
    onToggleSelection={jest.fn()}
    networkIds={networkIds}
  />
);
const observe = (networkId: NetworkId, info: object) =>
  act(async () =>
    recordRekeyObservation(
      'ADDR',
      networkId,
      stampRekeyInfo({ ...info } as never, issueRekeyObservation())
    )
  );

beforeEach(() => clearRekeyDisplayStatus());

it('two requested chains show one label each, read on its own network', async () => {
  const view = await render(item([VOI, ALGO]));
  await observe(VOI, { isRekeyed: false });
  await observe(ALGO, { isRekeyed: true, authAddress: 'X' });
  expect(view.getByText('Voi Network: standard')).toBeTruthy();
  expect(view.getByText('Algorand: rekeyed (checking)')).toBeTruthy();
  expect(view.getByRole('switch').props.accessibilityLabel).toBe(
    'A, ADDR, Voi Network: standard, Algorand: rekeyed (checking)'
  );
});

it('one requested chain is labelled on that chain, not the active network', async () => {
  const view = await render(item([ALGO]));
  await observe(VOI, { isRekeyed: false });
  await observe(ALGO, { isRekeyed: true, authAddress: 'X' });
  expect(view.getByText('rekeyed (checking)')).toBeTruthy();
  expect(view.queryByText('standard')).toBeNull();
});

it('with no chains given the active network labels the row as before', async () => {
  const view = await render(item());
  await observe(ALGO, { isRekeyed: true, authAddress: 'X' });
  expect(view.getByText('standard')).toBeTruthy();
});
