import algosdk from 'algosdk';
import { NetworkService } from '../index';
import { NetworkId } from '@/types/network';
import type { MimirAsset } from '@/services/mimir';
import type { AssetBalance } from '@/types/wallet';

// A syntactically valid address (all-zero public key).
const ADDRESS = algosdk.encodeAddress(new Uint8Array(32));

function mimirArc200(overrides: Partial<MimirAsset> = {}): MimirAsset {
  return {
    name: 'ARC Token',
    symbol: 'ARC',
    balance: '1000',
    decimals: 6,
    imageUrl: 'arc-img',
    usdValue: '1',
    verified: 0,
    accountId: ADDRESS,
    assetType: 'arc200',
    contractId: 1001,
    ...overrides,
  };
}

type Merge = (
  algodAssets: AssetBalance[],
  mimirAssets: MimirAsset[]
) => AssetBalance[];

/**
 * TASK-569: the indexer can report an ARC-200 balance that cannot be a holding
 * (the mint source shows minus the minted supply), or a malformed one. Those
 * entries are omitted rather than shown or summed into Account Value; valid
 * entries and algod-derived ASAs are unchanged.
 */
describe('NetworkService.mergeAssetsWithMimirData', () => {
  let service: NetworkService;
  let merge: Merge;

  beforeEach(() => {
    service = NetworkService.getInstance(NetworkId.VOI_MAINNET);
    merge = (algodAssets, mimirAssets) =>
      (service as any).mergeAssetsWithMimirData(algodAssets, mimirAssets);
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('omits a negative ARC-200 balance and keeps a valid one as a bigint', () => {
    const result = merge(
      [],
      [
        mimirArc200({ contractId: 1, balance: '-42441946385190650000' }),
        mimirArc200({ contractId: 2, balance: '123456789012345678901234' }),
      ]
    );

    expect(result).toHaveLength(1);
    expect(result[0].contractId).toBe(2);
    expect(typeof result[0].amount).toBe('bigint');
    expect(result[0].amount).toBe(BigInt('123456789012345678901234'));
  });

  it('omits fractional, exponent and non-numeric balances without throwing', () => {
    let result: AssetBalance[] = [];
    expect(() => {
      result = merge(
        [],
        [
          mimirArc200({ contractId: 1, balance: '1.5' }),
          mimirArc200({ contractId: 2, balance: '1e3' }),
          mimirArc200({ contractId: 3, balance: 'abc' }),
          mimirArc200({ contractId: 4, balance: '7' }),
        ]
      );
    }).not.toThrow();

    expect(result.map((a) => a.contractId)).toEqual([4]);
    expect(result[0].amount).toBe(7n);
  });

  it('keeps a missing or empty balance as 0n', () => {
    const result = merge(
      [],
      [
        mimirArc200({
          contractId: 1,
          balance: undefined as unknown as string,
        }),
        mimirArc200({ contractId: 2, balance: '' }),
      ]
    );

    expect(result.map((a) => a.contractId)).toEqual([1, 2]);
    expect(result[0].amount).toBe(0n);
    expect(result[1].amount).toBe(0n);
  });

  it('omits an ARC-200 with invalid decimals and keeps decimals: 0', () => {
    const result = merge(
      [],
      [
        mimirArc200({
          contractId: 1,
          decimals: undefined as unknown as number,
        }),
        mimirArc200({ contractId: 2, decimals: -1 }),
        mimirArc200({ contractId: 3, decimals: 1.5 }),
        mimirArc200({ contractId: 4, decimals: 0 }),
      ]
    );

    expect(result.map((a) => a.contractId)).toEqual([4]);
    expect(result[0].decimals).toBe(0);
    expect(result[0].amount).toBe(1000n);
  });

  it('leaves an algod ASA unchanged even when its Mimir row has a negative balance', () => {
    const algodAsa: AssetBalance = {
      assetId: 555,
      amount: 2500n,
      decimals: 2,
      name: 'Algod ASA',
      assetType: 'asa',
    };

    const result = merge(
      [algodAsa],
      [
        mimirArc200({
          assetType: 'asa',
          contractId: 555,
          balance: '-100',
          symbol: 'ASA',
          imageUrl: 'asa-img',
          usdValue: '2',
          verified: 1,
        }),
      ]
    );

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      ...algodAsa,
      symbol: 'ASA',
      imageUrl: 'asa-img',
      usdValue: '2',
      verified: 1,
      assetType: 'asa',
      contractId: 555,
    });
    expect(result[0].amount).toBe(2500n);
  });
});
