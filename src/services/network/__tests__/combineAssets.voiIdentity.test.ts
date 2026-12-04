jest.mock('../index', () => ({ NetworkService: {} }));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import { NetworkId } from '@/types/network';
import type { AccountBalance } from '@/types/wallet';
import type { MappedAsset, TokenMapping } from '@/services/token-mapping/types';
import tokenMappingService from '@/services/token-mapping';
import { MultiNetworkBalanceService } from '../multi-network';

const combineAssets = (
  MultiNetworkBalanceService as unknown as {
    combineAssets: (
      balances: { networkId: NetworkId; balance: AccountBalance }[],
      mappings: TokenMapping[]
    ) => MappedAsset[];
  }
).combineAssets.bind(MultiNetworkBalanceService);

it('keeps Algorand aVOI out of the VOI balance and source group', () => {
  const result = combineAssets(
    [
      {
        networkId: NetworkId.VOI_MAINNET,
        balance: {
          address: 'ADDR',
          amount: 5_000_000n,
          minBalance: 0n,
          assets: [],
        },
      },
      {
        networkId: NetworkId.ALGORAND_MAINNET,
        balance: {
          address: 'ADDR',
          amount: 2_000_000n,
          minBalance: 0n,
          assets: [
            {
              assetId: 2320775407,
              symbol: 'VOI',
              amount: 7_000_000n,
              decimals: 6,
              assetType: 'asa',
            },
          ],
        },
      },
    ],
    tokenMappingService.getCachedMappings()
  );
  const voi = result.find(
    (asset) =>
      asset.assetId === 0 && asset.primaryNetwork === NetworkId.VOI_MAINNET
  )!;
  expect(voi.isMapped).toBe(true);
  expect(voi.mappingId).toBe('voi-voi');
  expect(voi.amount).toBe(5_000_000n);
  expect(voi.sourceBalances.map((source) => source.balance.assetId)).toEqual([
    0,
  ]);
  const avoi = result.find((asset) => asset.assetId === 2320775407)!;
  expect(avoi.isMapped).toBe(false);
  expect(avoi.amount).toBe(7_000_000n);
});
