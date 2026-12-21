import React from 'react';
import { Platform, StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import TransactionListItem from '@/components/transaction/TransactionListItem';
import ClaimableTokenItem from '@/components/claimable/ClaimableTokenItem';
import FriendListItem from '@/components/social/FriendListItem';
import CollectionListItem from '../CollectionListItem';
import NFTGridView from '@/components/nft/NFTGridView';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/utils/bigint', () => ({ formatNativeBalance: () => '1' }));
jest.mock('expo-blur', () => ({
  BlurView: (props: object) =>
    require('react').createElement(require('react-native').View, {
      ...props,
      testID: 'blur',
    }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
  useCurrentNetworkConfig: () => ({ nativeToken: 'VOI' }),
}));
jest.mock('@/components/common/NativeTokenIcon', () => () => null);
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/services/names', () => ({ getNameProvider: () => null }));
jest.mock('@/services/nft', () => ({
  NFTService: { hasValidImage: () => false, getDisplayName: () => 'Seashell' },
}));

afterEach(() => {
  jest.restoreAllMocks();
});

const press = jest.fn();
it.each([
  [
    'Sent',
    () => (
      <TransactionListItem
        activeAccountAddress="sender"
        onPress={press}
        transaction={{
          id: 'id',
          from: 'sender',
          to: 'recipient',
          amount: 1n,
          fee: 1n,
          timestamp: 1,
          type: 'payment',
        }}
      />
    ),
  ],
  [
    'Token',
    () => (
      <ClaimableTokenItem
        onPress={press}
        item={{
          id: '1',
          contractId: 1,
          tokenName: 'Token',
          tokenSymbol: 'TKN',
          tokenDecimals: 0,
          tokenVerified: false,
          owner: 'owner',
          amount: 1n,
          ownerBalance: 2n,
          isClaimable: true,
          approval: {
            owner: 'owner',
            round: 1,
            amount: '1',
            spender: 'spender',
            timestamp: 1,
            contractId: 1,
            transactionId: 'id',
          },
        }}
      />
    ),
  ],
  [
    'friend.voi',
    () => (
      <FriendListItem
        onPress={press}
        friend={{
          id: '1',
          envoiName: 'friend.voi',
          address: 'recipient',
          addedAt: 1,
          isFavorite: true,
          profileLastUpdated: 1,
        }}
      />
    ),
  ],
  [
    'Shells',
    () => (
      <CollectionListItem
        onPress={press}
        collection={{
          contractId: 1,
          name: 'Shells',
          totalSupply: 1,
          mintRound: 1,
          blacklisted: false,
          creator: 'owner',
          deleted: 0,
          globalState: [],
          uniqueOwners: 1,
          burnedSupply: 0,
          verified: 1,
        }}
      />
    ),
  ],
  [
    'Seashell',
    () => (
      <NFTGridView
        onNFTPress={press}
        theme={lightTheme}
        nfts={[
          {
            contractId: 1,
            tokenId: '3',
            owner: 'owner',
            metadataURI: '',
            metadata: { name: 'Seashell' },
            approved: '',
            mintRound: 1,
            isBurned: false,
          },
        ]}
      />
    ),
  ],
] as const)(
  'renders the %s card on iOS without native blur',
  async (label, renderItem) => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    jest.spyOn(Platform, 'Version', 'get').mockReturnValue(26);
    const view = await render(renderItem());
    expect(view.getByText(label)).toBeTruthy();
    expect(
      view.queryAllByTestId('blur', { includeHiddenElements: true })
    ).toHaveLength(0);
    const panels = view.container.queryAll((node) => {
      const style = StyleSheet.flatten(node.props.style);
      return (
        style?.borderColor === lightTheme.glassLevels[2].border &&
        style.borderRadius === lightTheme.borderRadius.xl
      );
    });
    expect(panels).toHaveLength(1);
  }
);
