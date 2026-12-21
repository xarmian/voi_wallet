import React from 'react';
import { render } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { NetworkId } from '@/types/network';
import TransactionListItem from '../TransactionListItem';

const mockNetwork = NetworkId.VOI_MAINNET;
const mockGetName = jest.fn();
jest.mock('@/services/names', () => ({
  getNameProvider: () => ({ getName: mockGetName }),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig(mockNetwork),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/NativeTokenIcon', () => () => null);
jest.mock('expo-image', () => ({ Image: () => null }));

it('shows the counterparty name supplied by the list without an individual lookup', async () => {
  const address = makeAddress(31);
  const view = await render(
    <TransactionListItem
      transaction={{
        id: 'tx',
        type: 'payment',
        from: address,
        to: 'ME',
        amount: 1_500_000n,
        fee: 1000,
        timestamp: 1_700_000_000_000,
      }}
      activeAccountAddress="ME"
      names={new Map([[address, { address, name: 'alice.voi' }]])}
      onPress={() => {}}
    />
  );
  expect(view.getByText('alice.voi')).toBeTruthy();
  expect(mockGetName).not.toHaveBeenCalled();
});
