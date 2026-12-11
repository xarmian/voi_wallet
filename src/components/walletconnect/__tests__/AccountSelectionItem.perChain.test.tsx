// A session proposal can ask for more than one chain, and an account's rekey
// state differs per network: the row shows one label per requested chain,
// each read on that chain's network, never the active network's for all.
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, render, type RenderResult } from '@testing-library/react-native';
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
const item = (networkIds?: NetworkId[], type = AccountType.STANDARD) => (
  <AccountSelectionItem
    account={
      {
        id: 'a',
        address: 'ADDR',
        type,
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
// Every Text inside the node, in order, an empty one as ''.
const textsIn = (node: RenderResult['container']) =>
  node
    .queryAll((child) => child.type === 'Text')
    .map((text) => text.children.join(''));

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

it('two requested chains put their labels under the address, in the column that takes the free width', async () => {
  const view = await render(item([VOI, ALGO]));
  const details = view.getByText('A').parent!;
  expect(StyleSheet.flatten(details.props.style).flex).toBe(1);
  expect(textsIn(details)).toEqual([
    'A',
    'ADDR',
    'Voi Network: standard',
    'Algorand: standard',
  ]);
});

it('a requested chain with no type to show leaves no empty line', async () => {
  const view = await render(item([VOI, ALGO], AccountType.REKEYED));
  await observe(VOI, { isRekeyed: false });
  expect(textsIn(view.container)).toEqual([
    'A',
    'ADDR',
    'Algorand: rekeyed (checking)',
  ]);
});

it('one requested chain keeps its label beside the name column, not in it', async () => {
  const view = await render(item([VOI]));
  const details = view.getByText('A').parent!;
  expect(textsIn(details)).toEqual(['A', 'ADDR']);
  expect(textsIn(details.parent!)).toEqual(['A', 'ADDR', 'standard']);
});
