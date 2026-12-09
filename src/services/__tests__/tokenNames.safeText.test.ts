// src/services/swap imports networkStore, which needs AsyncStorage to load.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import algosdk from 'algosdk';
import { NetworkService } from '@/services/network';
import { toAssetSearchResult } from '@/services/network/assetSearchResult';
import { MimirApiService, type MimirAsset } from '@/services/mimir';
import SnowballApiService from '@/services/snowball';
import { DeflexSwapService } from '@/services/deflex';
import { SwapService } from '@/services/swap';
import { TransactionService } from '@/services/transactions';
import { TransactionTracker } from '@/services/security/transactionTracker';
import { SecureKeyManager } from '@/services/secure/keyManager';
import AlgorandPriceService from '@/services/algorand-price';
import { AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';

// Fungible token names and symbols (ASA name and unit name, ARC-200 name and
// symbol, swap-provider token lists) are chosen by the token creator. Bidi
// overrides, line separators and zero-width characters in them can reorder or
// hide text on screen, for example to imitate another token, so the services
// that bring them into the app hand them out as safe text.

const ADDRESS = algosdk.encodeAddress(new Uint8Array(32));
const RECIPIENT = algosdk.encodeAddress(new Uint8Array(32).fill(9));

const jsonResponse = (body: unknown) => ({
  ok: true,
  status: 200,
  statusText: 'OK',
  json: async () => body,
  text: async () => JSON.stringify(body),
});

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('ASA names and unit names from algod are safe text', () => {
  let service: NetworkService;

  beforeEach(() => {
    service = NetworkService.getInstance(NetworkId.VOI_MAINNET);
    (service as any).assetParamsCache.clear();
    (service as any).rekeyInfoCache.clear();
  });

  const holdAsa = (params: Record<string, unknown>) => {
    jest.spyOn(service as any, 'getMimirAssets').mockResolvedValue([]);
    jest.spyOn(service, 'isFeatureAvailable').mockReturnValue(false);
    jest
      .spyOn(AlgorandPriceService, 'getAssetPrices')
      .mockResolvedValue(new Map<number, number>());
    (service as any).algodClient = {
      accountInformation: () => ({
        do: async () => ({
          amount: 1_000_000n,
          minBalance: 100_000n,
          assets: [{ assetId: 77n, amount: 5n }],
        }),
      }),
      getAssetByID: () => ({
        do: async () => ({ params: { decimals: 0, ...params } }),
      }),
    };
  };

  it("strips bidi overrides and zero-width characters from a held ASA's name and unit name", async () => {
    holdAsa({ name: 'Good\u202eName\u200bX', unitName: 'U\u2028N' });

    const first = await service.getAccountBalance(ADDRESS);
    expect(first.assets[0].name).toBe('Good NameX');
    expect(first.assets[0].unitName).toBe('U N');

    // The second load reads the params cache, which holds the safe text.
    const second = await service.getAccountBalance(ADDRESS);
    expect(second.assets[0].name).toBe('Good NameX');
    expect(second.assets[0].unitName).toBe('U N');
  });

  it("leaves a held ASA's name unset when it is only invisible characters", async () => {
    holdAsa({ name: '\u200b\u2066', unitName: 'OK' });

    const result = await service.getAccountBalance(ADDRESS);
    expect(result.assets[0].name).toBeUndefined();
    expect(result.assets[0].unitName).toBe('OK');
  });

  it('hands out safe asset params from getCachedAssetParams', async () => {
    jest.spyOn(service as any, 'getAssetInfo').mockResolvedValue({
      params: { decimals: 2, name: 'x\u202ey', unitName: '\u200b' },
    });

    const params = await service.getCachedAssetParams(88);
    expect(params?.name).toBe('x y');
    expect(params?.unitName).toBeUndefined();
    expect(params?.decimals).toBe(2);
  });

  it('falls back to the Mimir name when the algod name is only invisible characters', async () => {
    const mimirAsa: MimirAsset = {
      name: 'Real',
      symbol: 'RL',
      balance: '5',
      decimals: 0,
      imageUrl: '',
      usdValue: '0',
      verified: 0,
      accountId: ADDRESS,
      assetType: 'asa',
      contractId: 77,
    };
    jest.spyOn(service as any, 'getMimirAssets').mockResolvedValue([mimirAsa]);
    (service as any).algodClient = {
      accountInformation: () => ({
        do: async () => ({ assets: [{ assetId: 77n, amount: 5n }] }),
      }),
    };
    jest.spyOn(service as any, 'getAssetInfo').mockResolvedValue({
      params: { decimals: 0, name: '\u200b', unitName: 'X\u202eY' },
    });

    const result = await service.getSingleAssetBalance(ADDRESS, 77);
    expect(result?.name).toBe('Real');
    expect(result?.unitName).toBe('X Y');
  });
});

describe('Mimir asset and ARC-200 token names are safe text', () => {
  const mimir = MimirApiService.forNetwork(NetworkId.VOI_MAINNET)!;

  const respondWith = (body: unknown) =>
    jest
      .spyOn(mimir as any, 'fetchWithRetry')
      .mockResolvedValue(jsonResponse(body));

  it('strips Mimir account asset names and symbols', async () => {
    respondWith({
      balances: [
        {
          name: 'Ev\u202eil',
          symbol: 'S\u200bYM',
          balance: '1',
          decimals: 0,
          imageUrl: '',
          usdValue: '0',
          verified: 0,
          accountId: ADDRESS,
          assetType: 'arc200',
          contractId: 5,
        },
      ],
      'next-token': null,
    });

    const [asset] = await mimir.getAllAccountAssets(ADDRESS);
    expect(asset.name).toBe('Ev il');
    expect(asset.symbol).toBe('SYM');
    expect(asset.balance).toBe('1');
  });

  it('strips ARC-200 token metadata, and an invisible or non-string name reads as empty', async () => {
    respondWith({
      tokens: [
        { contractId: 1, name: '\u200b\u2066', symbol: 'T\u2028K' },
        { contractId: 2, name: 42, symbol: 'X' },
        { contractId: 3, name: 'A'.repeat(100), symbol: 'Y' },
      ],
      'next-token': null,
      'total-count': 3,
      'current-round': 1,
    });

    const { tokens } = await mimir.getArc200TokensMetadata([1, 2, 3]);
    expect(tokens[0].name).toBe('');
    expect(tokens[0].symbol).toBe('T K');
    expect(tokens[1].name).toBe('');
    expect(tokens[2].name).toBe('A'.repeat(60));
    expect(tokens[2].contractId).toBe(3);
  });
});

describe('asset search results are safe text', () => {
  it('falls back to the placeholder for an invisible name and strips the unit name', () => {
    const result = toAssetSearchResult({
      index: 5,
      params: {
        name: '\u200b',
        unitName: '\u200b',
        'unit-name': 'A\u202eB',
        total: 1,
        decimals: 0,
        creator: ADDRESS,
      },
    });
    expect(result.name).toBe('Asset 5');
    expect(result.unitName).toBe('A B');
  });

  it('strips a visible name', () => {
    const result = toAssetSearchResult({
      index: 6,
      params: {
        name: 'N\u2028M\u200b',
        unitName: 'U',
        total: 1,
        decimals: 0,
        creator: ADDRESS,
      },
    });
    expect(result.name).toBe('N M');
    expect(result.unitName).toBe('U');
  });
});

describe('swap provider token names and symbols are safe text', () => {
  const realFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    fetchMock = jest.fn();
    (global as unknown as { fetch: unknown }).fetch = fetchMock;
    SnowballApiService.clearCache();
  });

  afterEach(() => {
    (global as unknown as { fetch: unknown }).fetch = realFetch;
  });

  it('Snowball token names and symbols are safe text', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        tokens: [
          { id: '1', symbol: 'V\u202eOI', name: 'N\u2028M', decimals: 6 },
        ],
      })
    );

    const [token] = await SnowballApiService.getTokens(true);
    expect(token.symbol).toBe('V OI');
    expect(token.name).toBe('N M');

    const swapToken = await SwapService.getProvider(
      NetworkId.VOI_MAINNET
    ).getTokenById(1);
    expect(swapToken?.symbol).toBe('V OI');
    expect(swapToken?.name).toBe('N M');
  });

  it('Deflex token names and symbols are safe text', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        '31566704': {
          id: '31566704',
          name: 'US\u200bDC',
          unit_name: '\u202eUSDC',
          decimals: 6,
        },
      })
    );

    const [token] = await DeflexSwapService.getInstance(
      NetworkId.ALGORAND_MAINNET
    ).getTokens(true);
    expect(token.id).toBe(31566704);
    expect(token.name).toBe('USDC');
    expect(token.symbol).toBe('USDC');
  });
});

describe('transaction validation names the asset as safe text', () => {
  it('the recipient opt-in error names the asset as safe text', async () => {
    jest
      .spyOn(TransactionTracker, 'validateNewTransaction')
      .mockResolvedValue([]);
    jest
      .spyOn(SecureKeyManager, 'getSigningInfo')
      .mockResolvedValue({ canSign: true } as never);
    const stub = {
      getAccountBalance: async (address: string) =>
        address === ADDRESS
          ? {
              address,
              amount: 10_000_000n,
              minBalance: 0n,
              assets: [
                { assetType: 'asa', assetId: 7, amount: 1_000n, decimals: 0 },
              ],
            }
          : { address, amount: 0n, minBalance: 0n, assets: [] },
      estimateTransactionFee: async () => 1_000,
      getCurrentNetworkId: () => NetworkId.VOI_MAINNET,
      getAlgodClient: () => ({
        getAssetByID: () => ({
          do: async () => ({
            params: { name: '\u200b', unitName: 'U\u202eN' },
          }),
        }),
      }),
    };
    jest.spyOn(NetworkService, 'getInstance').mockReturnValue(stub as never);

    const errors = await TransactionService.validateTransaction(
      {
        from: ADDRESS,
        to: RECIPIENT,
        amount: 1_000,
        assetId: 7,
        assetType: 'asa',
        networkId: NetworkId.VOI_MAINNET,
      },
      { address: ADDRESS, type: AccountType.STANDARD }
    );

    expect(errors.join('\n')).toContain('receive U N (Asset ID: 7)');
  });
});
