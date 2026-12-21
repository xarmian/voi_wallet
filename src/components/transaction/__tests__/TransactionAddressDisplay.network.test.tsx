import React from 'react';
import { act, render } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { NetworkId } from '@/types/network';
import TransactionAddressDisplay from '../TransactionAddressDisplay';

let mockNetwork: string = NetworkId.VOI_MAINNET;
const mockGetName = jest.fn();
const mockGetNameProvider = jest.fn((id: string) => ({
  getName: (address: string) => mockGetName(id, address),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
}));
jest.mock('@/services/names', () => ({
  getNameProvider: (id: string) => mockGetNameProvider(id),
}));

const address = makeAddress(31);

beforeEach(() => {
  mockNetwork = NetworkId.VOI_MAINNET;
  mockGetName.mockReset();
});

it('shows the short address until the list supplies a name without a row lookup', async () => {
  const view = await render(
    <TransactionAddressDisplay address={address} isOutgoing names={new Map()} />
  );
  expect(
    view.getByText(`${address.slice(0, 6)}...${address.slice(-4)}`)
  ).toBeTruthy();

  const names = new Map([[address, { name: 'alice.voi', address }]]);
  await view.rerender(
    <TransactionAddressDisplay address={address} isOutgoing names={names} />
  );
  expect(view.getByText('alice.voi')).toBeTruthy();
  expect(mockGetNameProvider).not.toHaveBeenCalled();
  expect(mockGetName).not.toHaveBeenCalled();
});

it('looks the name up again on the new network and drops the old one', async () => {
  mockGetName.mockImplementation(async (id: string) =>
    id === NetworkId.VOI_MAINNET ? { name: 'alice.voi', address } : null
  );
  const view = await render(
    <TransactionAddressDisplay address={address} isOutgoing />
  );
  expect(await view.findByText('alice.voi')).toBeTruthy();

  mockNetwork = NetworkId.ALGORAND_MAINNET;
  await act(async () => {
    view.rerender(<TransactionAddressDisplay address={address} isOutgoing />);
  });

  expect(mockGetName).toHaveBeenLastCalledWith(
    NetworkId.ALGORAND_MAINNET,
    address
  );
  expect(view.queryByText('alice.voi')).toBeNull();
});

it('ignores a lookup from the previous network that answers late', async () => {
  let answerVoi: (value: unknown) => void = () => {};
  mockGetName.mockImplementation((id: string) =>
    id === NetworkId.VOI_MAINNET
      ? new Promise((resolve) => {
          answerVoi = resolve;
        })
      : Promise.resolve({ name: 'alice.algo', address })
  );
  const view = await render(
    <TransactionAddressDisplay address={address} isOutgoing />
  );

  mockNetwork = NetworkId.ALGORAND_MAINNET;
  await act(async () => {
    view.rerender(<TransactionAddressDisplay address={address} isOutgoing />);
  });
  expect(await view.findByText('alice.algo')).toBeTruthy();

  await act(async () => {
    answerVoi({ name: 'alice.voi', address });
  });
  expect(view.queryByText('alice.voi')).toBeNull();
  expect(view.getByText('alice.algo')).toBeTruthy();
});
