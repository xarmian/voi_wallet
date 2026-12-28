import {
  NetworkRekeyStatusService,
  REKEY_STATUS_TTL,
} from '@/services/wallet/networkRekeyStatus';
import { invalidateRekeyStatus } from '@/services/wallet/rekeyStatusInvalidation';
import { PeraAssetMetadataService } from '@/services/assetMetadata/pera';
import algosdk from 'algosdk';
import { NetworkService } from '../index';
import { NetworkId } from '@/types/network';
import type { AccountBalance } from '@/types/wallet';
import VoiPriceService from '@/services/price';
import AlgorandPriceService from '@/services/algorand-price';
import { fiatValueOfBalance } from '@/utils/fiatValue';
import { getNetworkConfig } from '../config';

// A syntactically valid address (all-zero public key) so isValidAddress passes.
const ADDRESS = algosdk.encodeAddress(new Uint8Array(32));
// A distinct, valid auth address for the rekeyed-account cases.
const AUTH_ADDR = algosdk.encodeAddress(new Uint8Array(32).fill(7));
const AUTH_PUBLIC_KEY = algosdk.decodeAddress(AUTH_ADDR).publicKey;

/** An account request that answers the same with or without `exclude`. */
const accountRequest = (read: () => Promise<unknown>) => ({
  do: read,
  exclude: () => ({ do: read }),
});

interface AlgodProbe {
  algodClient: any;
  accountInfoCalls: () => number;
  getAssetByIDIds: () => number[];
  maxInFlight: () => number;
}

/**
 * Build a mock algod client that records how many times accountInformation is
 * called (to prove the dedup) and the peak concurrency of getAssetByID (to
 * prove the batch is concurrency-capped, not unbounded).
 */
function makeAlgodProbe(accountResponse: any, assetDelayMs = 5): AlgodProbe {
  let accountInfoCalls = 0;
  const getAssetByIDIds: number[] = [];
  let inFlight = 0;
  let maxInFlight = 0;

  const algodClient = {
    accountInformation: (_addr: string) =>
      accountRequest(async () => {
        accountInfoCalls += 1;
        return accountResponse;
      }),
    getAssetByID: (id: number) => ({
      do: async () => {
        getAssetByIDIds.push(id);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, assetDelayMs));
        inFlight -= 1;
        return {
          params: { decimals: 6, name: `Asset ${id}`, unitName: `A${id}` },
        };
      },
    }),
  };

  return {
    algodClient,
    accountInfoCalls: () => accountInfoCalls,
    getAssetByIDIds: () => [...getAssetByIDIds],
    maxInFlight: () => maxInFlight,
  };
}

function makeAssets(count: number, startId = 1000) {
  return Array.from({ length: count }, (_, i) => ({
    assetId: BigInt(startId + i),
    amount: BigInt(100 + i),
  }));
}

/** Add a paged holdings read to a mock algod client; returns the requests. */
function addPages(algodClient: any, answer: (token?: string) => Promise<any>) {
  const requests: { limit?: number; token?: string }[] = [];
  algodClient.accountAssetsInformation = () => {
    const request: { limit?: number; token?: string } = {};
    const builder = {
      limit: (limit: number) => {
        request.limit = limit;
        return builder;
      },
      next: (token: string) => {
        request.token = token;
        return builder;
      },
      do: () => {
        requests.push(request);
        return answer(request.token);
      },
    };
    return builder;
  };
  return requests;
}

describe('NetworkService.getAccountBalance (batch + dedupe, TASK-46)', () => {
  let service: NetworkService;

  beforeEach(() => {
    jest
      .spyOn(PeraAssetMetadataService.prototype, 'getVerifiedTiers')
      .mockResolvedValue(new Map());
    service = NetworkService.getInstance(NetworkId.ALGORAND_MAINNET);
    // Wipe shared-singleton caches so each test starts clean.
    (service as any).assetParamsCache.clear();
    (service as any).rekeyInfoCache.clear();
    // Neutralise the heavy side-paths so we can focus on batching + dedupe.
    jest.spyOn(service as any, 'getMimirAssets').mockResolvedValue([]);
    jest.spyOn(service, 'isFeatureAvailable').mockReturnValue(true);
    jest
      .spyOn(AlgorandPriceService, 'getAssetPrices')
      .mockResolvedValue(new Map<number, number>([[0, 1.5]]));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('leaves nativePrice undefined when Algorand prices omit asset 0', async () => {
    jest
      .mocked(AlgorandPriceService.getAssetPrices)
      .mockResolvedValue(new Map());
    (service as any).algodClient = makeAlgodProbe({
      amount: 1n,
      assets: [],
    }).algodClient;
    const result = await service.getAccountBalance(ADDRESS);
    expect(AlgorandPriceService.getAssetPrices).toHaveBeenCalledWith([0]);
    expect(result.nativePrice).toBeUndefined();
  });

  it('leaves nativePrice undefined when Voi returns a zero price', async () => {
    const voi = NetworkService.getInstance(NetworkId.VOI_MAINNET);
    jest.spyOn(voi as any, 'getMimirAssets').mockResolvedValue([]);
    jest.spyOn(VoiPriceService, 'getVoiPrice').mockResolvedValue(0);
    (voi as any).algodClient = makeAlgodProbe({
      amount: 1n,
      assets: [],
    }).algodClient;
    const result = await voi.getAccountBalance(ADDRESS);
    expect(VoiPriceService.getVoiPrice).toHaveBeenCalled();
    expect(result.nativePrice).toBeUndefined();
  });

  it('keeps a very small unit price, so a large holding has a value', async () => {
    jest
      .mocked(AlgorandPriceService.getAssetPrices)
      .mockResolvedValue(new Map([[1000, 0.0000001]]));
    (service as any).algodClient = makeAlgodProbe({
      amount: 0n,
      minBalance: 0n,
      assets: [{ assetId: 1000n, amount: 1_000_000_000_000_000n }],
    }).algodClient;
    const result = await service.getAccountBalance(ADDRESS);
    expect(Number(result.assets[0].usdValue)).toBe(0.0000001);
    expect(
      fiatValueOfBalance(result, getNetworkConfig(NetworkId.ALGORAND_MAINNET))
    ).toBeCloseTo(100);
  });

  it('adds Pera tiers to held ASAs and leaves unlisted holdings alone', async () => {
    jest
      .mocked(PeraAssetMetadataService.prototype.getVerifiedTiers)
      .mockResolvedValue(
        new Map([
          [1000, 'verified'],
          [1001, 'trusted'],
          [1002, 'suspicious'],
          [1003, 'unverified'],
        ] as const)
      );
    (service as any).algodClient = makeAlgodProbe({
      amount: 1n,
      assets: makeAssets(5),
    }).algodClient;
    const { assets } = await service.getAccountBalance(ADDRESS);
    expect(assets.map((a) => [a.verificationTier, a.verified])).toEqual([
      ['verified', 1],
      ['trusted', 1],
      ['suspicious', 0],
      ['unverified', 0],
      [undefined, undefined],
    ]);
    expect(assets[4]).not.toHaveProperty('verificationTier');
    expect(assets[4]).not.toHaveProperty('verified');
  });

  // Real timers: the balance path's other timers stall under fake ones.
  it('loads balances without tiers when the Pera list hangs past 4 seconds', async () => {
    jest
      .mocked(PeraAssetMetadataService.prototype.getVerifiedTiers)
      .mockReturnValue(new Promise(() => {}));
    (service as any).algodClient = makeAlgodProbe({
      amount: 1n,
      assets: makeAssets(1),
    }).algodClient;
    const started = Date.now();
    let settled = false;
    const pending = service.getAccountBalance(ADDRESS).finally(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 3500));
    expect(settled).toBe(false);
    const { assets } = await pending;
    expect(Date.now() - started).toBeGreaterThanOrEqual(3990);
    expect(assets[0]).toMatchObject({ assetId: 1000, amount: 100n });
    expect(assets[0]).not.toHaveProperty('verificationTier');
  }, 10000);

  it('keeps balances when the Pera request rejects', async () => {
    jest
      .mocked(PeraAssetMetadataService.prototype.getVerifiedTiers)
      .mockRejectedValue(new Error('offline'));
    (service as any).algodClient = makeAlgodProbe({
      amount: 1n,
      assets: makeAssets(1),
    }).algodClient;
    const { assets } = await service.getAccountBalance(ADDRESS);
    expect(assets[0]).toMatchObject({ assetId: 1000, amount: 100n });
    expect(assets[0]).not.toHaveProperty('verificationTier');
    expect(
      PeraAssetMetadataService.prototype.getVerifiedTiers
    ).toHaveBeenCalledTimes(1);
  });

  it('adds a Pera tier to a single ASA', async () => {
    jest
      .mocked(PeraAssetMetadataService.prototype.getVerifiedTiers)
      .mockResolvedValue(new Map([[1000, 'trusted']] as const));
    (service as any).algodClient = makeAlgodProbe({
      amount: 1n,
      assets: makeAssets(1),
    }).algodClient;
    jest
      .spyOn(service as any, 'getAssetInfo')
      .mockResolvedValue({ params: { decimals: 6 } });
    expect(await service.getSingleAssetBalance(ADDRESS, 1000)).toMatchObject({
      verificationTier: 'trusted',
      verified: 1,
    });
  });

  it('keeps Voi Mimir verification without calling Pera', async () => {
    const voi = NetworkService.getInstance(NetworkId.VOI_MAINNET);
    (voi as any).algodClient = makeAlgodProbe({
      amount: 1n,
      assets: makeAssets(1),
    }).algodClient;
    jest
      .spyOn(voi as any, 'getMimirAssets')
      .mockResolvedValue([{ assetType: 'asa', contractId: 1000, verified: 1 }]);
    jest.spyOn(voi as any, 'getPricingData').mockResolvedValue({});
    const { assets } = await voi.getAccountBalance(ADDRESS);
    expect(assets[0].verified).toBe(1);
    expect(assets[0]).not.toHaveProperty('verificationTier');
    expect(
      PeraAssetMetadataService.prototype.getVerifiedTiers
    ).not.toHaveBeenCalled();
  });

  // TASK-421 (c): a failed rekey lookup must be distinguishable from "not
  // rekeyed", so nothing persists a metadata conversion from the fallback.
  it('flags a failed bulk rekey lookup unavailable, never plain not-rekeyed', async () => {
    jest
      .spyOn(service, 'getAccountRekeyInfo')
      .mockRejectedValue(new Error('algod 503'));
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await service.getMultipleAccountRekeyInfo([ADDRESS]);
    expect(result[ADDRESS]).toEqual({ isRekeyed: false, unavailable: true });
  });

  it('flags the rekey fallback unavailable when the rekey lookup fails', async () => {
    let callCount = 0;
    (service as any).algodClient = {
      accountInformation: () =>
        accountRequest(async () => {
          callCount += 1;
          if (callCount === 1) {
            return { amount: 1n, minBalance: 100_000n, assets: [] };
          }
          throw new Error('algod 503');
        }),
    };
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const result = await service.getAccountBalance(ADDRESS);

    expect(result.rekeyInfo).toEqual({ isRekeyed: false, unavailable: true });
  });

  it('reads rekey authority from an INDEPENDENT fetch, not the shared balance snapshot (DR-1); dedupes only pricing', async () => {
    // DR-1 guard: the balance snapshot is plain, but the rekey path's own
    // (distinct, later) request shows the account rekeyed. The returned
    // rekeyInfo MUST reflect rekey's own fetch — proving the shared balance
    // snapshot is never fed into the signing-authority path. This is why the
    // rekey fetch is intentionally NOT deduped (only pricing is).
    const balanceSnapshot = {
      amount: 5_000_000n,
      minBalance: 100_000n,
      assets: [],
    };
    const rekeySnapshot = {
      amount: 5_000_000n,
      minBalance: 100_000n,
      assets: [],
      authAddr: { publicKey: AUTH_PUBLIC_KEY },
    };
    let callCount = 0;
    (service as any).algodClient = {
      accountInformation: () =>
        accountRequest(async () => {
          callCount += 1;
          // Call 1 = balance (shared into pricing); call 2 = rekey's own fetch.
          return callCount === 1 ? balanceSnapshot : rekeySnapshot;
        }),
    };
    (service as any).indexerClient = {
      lookupAccountTransactions: () => ({
        txType: () => ({
          limit: () => ({
            do: async () => ({
              transactions: [{ rekeyTo: AUTH_ADDR, roundTime: 1_700_000_000 }],
            }),
          }),
        }),
      }),
    };

    const result = await service.getAccountBalance(ADDRESS);

    // rekeyInfo reflects rekey's OWN (rekeyed) snapshot, not the plain balance
    // snapshot.
    expect(result.rekeyInfo).toEqual({
      isRekeyed: true,
      authAddress: AUTH_ADDR,
      rekeyedAt: 1_700_000_000 * 1000,
    });
    // Exactly 2 accountInformation calls on Algorand: balance (reused by
    // pricing) + rekey's independent fetch. Pre-refactor was 3 (pricing
    // re-fetched); the pricing dedup removes that third call.
    expect(callCount).toBe(2);
    // Pricing ran off the shared balance snapshot (no assets → just ALGO).
    expect(AlgorandPriceService.getAssetPrices).toHaveBeenCalledWith([0]);
  });

  it('asks for the full record for the balance and for no holdings for the authority', async () => {
    const requests: string[] = [];
    const { algodClient } = makeAlgodProbe({});
    algodClient.accountInformation = () => ({
      do: async () => {
        requests.push('full');
        return { amount: 1n, minBalance: 1n, assets: makeAssets(1) };
      },
      exclude: (left: string) => ({
        do: async () => {
          requests.push(`exclude ${left}`);
          return { amount: 1n, authAddr: { publicKey: AUTH_PUBLIC_KEY } };
        },
      }),
    });
    (service as any).algodClient = algodClient;
    (service as any).indexerClient = {
      lookupAccountTransactions: () => ({
        txType: () => ({
          limit: () => ({ do: async () => ({ transactions: [] }) }),
        }),
      }),
    };

    const result = await service.getAccountBalance(ADDRESS);

    expect(requests).toEqual(['full', 'exclude all']);
    expect(result.assets.map((a) => a.assetId)).toEqual([1000]);
    expect(result.rekeyInfo).toEqual({
      isRekeyed: true,
      authAddress: AUTH_ADDR,
    });
  });

  it('resolves ASA metadata in a concurrency-capped batch (not serial, not unbounded)', async () => {
    const HOLDINGS = 20;
    const probe = makeAlgodProbe({
      amount: 5_000_000n,
      minBalance: 100_000n,
      assets: makeAssets(HOLDINGS),
    });
    (service as any).algodClient = probe.algodClient;

    const result = await service.getAccountBalance(ADDRESS);

    // Every holding is looked up...
    expect(probe.getAssetByIDIds()).toHaveLength(HOLDINGS);
    expect(result.assets).toHaveLength(HOLDINGS);
    // ...concurrently (peak > 1, so it's not the old serial loop)...
    expect(probe.maxInFlight()).toBeGreaterThan(1);
    // ...but bounded by the cap of 8 (never fans out to all 20 at once).
    expect(probe.maxInFlight()).toBeLessThanOrEqual(8);
    // Output order matches the account's holdings order.
    expect(result.assets.map((a) => a.assetId)).toEqual(
      makeAssets(HOLDINGS).map((a) => Number(a.assetId))
    );
  });

  it('preserves the assetParamsCache: a second load re-uses cached params (no repeat getAssetByID)', async () => {
    const probe = makeAlgodProbe({
      amount: 5_000_000n,
      minBalance: 100_000n,
      assets: makeAssets(4),
    });
    (service as any).algodClient = probe.algodClient;

    await service.getAccountBalance(ADDRESS);
    expect(probe.getAssetByIDIds()).toHaveLength(4);

    await service.getAccountBalance(ADDRESS);
    // Still 4 total — the second load hit the immutable-params cache.
    expect(probe.getAssetByIDIds()).toHaveLength(4);
  });

  it('omits (does not fabricate) an asset whose getAssetByID rejects, without failing the batch', async () => {
    const probe = makeAlgodProbe({
      amount: 5_000_000n,
      minBalance: 100_000n,
      assets: makeAssets(3),
    });
    // Make the middle asset's lookup reject; the other two must still resolve.
    const failingId = 1001;
    const originalGetAssetByID = probe.algodClient.getAssetByID;
    probe.algodClient.getAssetByID = (id: number) => {
      if (id === failingId) {
        return { do: async () => Promise.reject(new Error('boom')) };
      }
      return originalGetAssetByID(id);
    };
    (service as any).algodClient = probe.algodClient;

    const result = await service.getAccountBalance(ADDRESS);

    expect(result.assets.map((a) => a.assetId)).toEqual([1000, 1002]);
  });

  it('omits (and does not cache a fabricated 0 for) a FULFILLED asset with undefined/invalid decimals, but keeps a real decimals:0', async () => {
    const undefinedDecId = 1000; // fulfilled but params.decimals is missing
    const zeroDecId = 1001; // legitimate 0-decimals ASA (defined 0)
    (service as any).algodClient = {
      accountInformation: () =>
        accountRequest(async () => ({
          amount: 1n,
          minBalance: 1n,
          assets: [
            { assetId: BigInt(undefinedDecId), amount: 5n },
            { assetId: BigInt(zeroDecId), amount: 7n },
          ],
        })),
      getAssetByID: (id: number) => ({
        do: async () =>
          id === undefinedDecId
            ? { params: { name: 'No Decimals', unitName: 'NODEC' } }
            : {
                params: {
                  decimals: 0,
                  name: 'Zero Decimals',
                  unitName: 'ZERO',
                },
              },
      }),
    };

    const result = await service.getAccountBalance(ADDRESS);

    // Malformed-decimals asset omitted (never fabricated to 0); real 0 kept.
    expect(result.assets.map((a) => a.assetId)).toEqual([zeroDecId]);
    expect(result.assets.find((a) => a.assetId === zeroDecId)?.decimals).toBe(
      0
    );
    // No fabricated 0 cached for the malformed asset...
    expect((service as any).assetParamsCache.has(String(undefinedDecId))).toBe(
      false
    );
    // ...but the genuine 0-decimals asset IS cached.
    expect(
      (service as any).assetParamsCache.get(String(zeroDecId))?.decimals
    ).toBe(0);
  });

  it('reads the details of many unknown assets in pages, not one by one', async () => {
    const assets = makeAssets(20);
    const probe = makeAlgodProbe({ amount: 1n, minBalance: 1n, assets });
    // Another order and other amounts than the account read.
    const holdings = [...assets].reverse().map(({ assetId }) => ({
      assetHolding: { assetId, amount: 9n, isFrozen: false },
      assetParams: { decimals: 2, name: `Paged ${assetId}`, unitName: 'PG' },
    }));
    const requests = addPages(probe.algodClient, async (token) =>
      token === undefined
        ? { assetHoldings: holdings.slice(0, 12), nextToken: 'second' }
        : { assetHoldings: holdings.slice(12) }
    );
    (service as any).algodClient = probe.algodClient;

    const result = await service.getAccountBalance(ADDRESS);

    expect(requests).toEqual([
      { limit: 1000 },
      { limit: 1000, token: 'second' },
    ]);
    expect(probe.getAssetByIDIds()).toEqual([]);
    expect(
      result.assets.map(({ assetId, amount, decimals, name, unitName }) => ({
        assetId,
        amount,
        decimals,
        name,
        unitName,
      }))
    ).toEqual(
      assets.map(({ assetId, amount }) => ({
        assetId: Number(assetId),
        amount,
        decimals: 2,
        name: `Paged ${assetId}`,
        unitName: 'PG',
      }))
    );

    const again = await service.getAccountBalance(ADDRESS);
    expect(again.assets).toHaveLength(20);
    expect(requests).toHaveLength(2);
    expect(probe.getAssetByIDIds()).toEqual([]);
  });

  it('looks up one by one what the pages do not give', async () => {
    const assets = makeAssets(20);
    const probe = makeAlgodProbe({ amount: 1n, minBalance: 1n, assets });
    const withoutParams = 1003;
    const unusableDecimals = 1005;
    const paramsOf = (id: number) => {
      if (id === withoutParams) return undefined;
      if (id === unusableDecimals) return { decimals: -1, name: 'Unusable' };
      return { decimals: 2, name: `Paged ${id}` };
    };
    const requests = addPages(probe.algodClient, async (token) => {
      if (token !== undefined) throw new Error('page 503');
      return {
        assetHoldings: assets.slice(0, 10).map(({ assetId, amount }) => ({
          assetHolding: { assetId, amount, isFrozen: false },
          assetParams: paramsOf(Number(assetId)),
        })),
        nextToken: 'second',
      };
    });
    (service as any).algodClient = probe.algodClient;
    jest.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await service.getAccountBalance(ADDRESS);

    const lookedUp = [
      withoutParams,
      unusableDecimals,
      ...assets.slice(10).map(({ assetId }) => Number(assetId)),
    ];
    expect(requests).toHaveLength(2);
    expect(probe.getAssetByIDIds()).toEqual(lookedUp);
    // The pages say 2 decimals, the lookups 6.
    expect(
      result.assets.map(({ assetId, decimals }) => [assetId, decimals])
    ).toEqual(
      assets.map(({ assetId }) => [
        Number(assetId),
        lookedUp.includes(Number(assetId)) ? 6 : 2,
      ])
    );
  });
});

describe('NetworkService.getAccountRekeyInfo (independent fetch, DR-1)', () => {
  let service: NetworkService;

  const makeIndexer = () => ({
    lookupAccountTransactions: () => ({
      txType: () => ({
        limit: () => ({
          do: async () => ({
            transactions: [{ rekeyTo: AUTH_ADDR, roundTime: 1_700_000_000 }],
          }),
        }),
      }),
    }),
  });

  beforeEach(() => {
    service = NetworkService.getInstance(NetworkId.ALGORAND_MAINNET);
    (service as any).rekeyInfoCache.clear();
    (service as any).indexerClient = makeIndexer();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('a PLAIN account resolves to { isRekeyed: false } from its own accountInformation fetch', async () => {
    const plainAccount = { amount: 1n, minBalance: 1n, assets: [] };
    let accountInfoCalls = 0;
    (service as any).algodClient = {
      accountInformation: () =>
        accountRequest(async () => {
          accountInfoCalls += 1;
          return plainAccount;
        }),
    };

    const result = await service.getAccountRekeyInfo(ADDRESS);

    expect(result).toEqual({ isRekeyed: false });
    expect(accountInfoCalls).toBe(1);
  });

  it('a REKEYED account resolves authAddress + rekeyedAt from its own fetch + indexer lookup', async () => {
    const rekeyedAccount = {
      amount: 1n,
      minBalance: 1n,
      assets: [],
      authAddr: { publicKey: AUTH_PUBLIC_KEY },
    };
    let accountInfoCalls = 0;
    (service as any).algodClient = {
      accountInformation: () =>
        accountRequest(async () => {
          accountInfoCalls += 1;
          return rekeyedAccount;
        }),
    };

    const result = await service.getAccountRekeyInfo(ADDRESS);

    // This is the signing-authority surface persisted into canSign/authAddress.
    expect(result).toEqual({
      isRekeyed: true,
      authAddress: AUTH_ADDR,
      rekeyedAt: 1_700_000_000 * 1000,
    });
    expect(accountInfoCalls).toBe(1);
  });

  it('skips the rekeyedAt indexer lookup when skipTimestamp is true (signing path), unchanged', async () => {
    const rekeyedAccount = { authAddr: { publicKey: AUTH_PUBLIC_KEY } };
    (service as any).algodClient = {
      accountInformation: () => accountRequest(async () => rekeyedAccount),
    };
    let indexerCalls = 0;
    (service as any).indexerClient = {
      lookupAccountTransactions: () => {
        indexerCalls += 1;
        return makeIndexer().lookupAccountTransactions();
      },
    };

    const result = await service.getAccountRekeyInfo(ADDRESS, true);

    expect(result).toEqual({ isRekeyed: true, authAddress: AUTH_ADDR });
    expect(indexerCalls).toBe(0);
  });

  it('invalidates cached authority and rejects caching a response from before invalidation', async () => {
    let finish!: (info: object) => void;
    const fetch = jest.fn(
      () =>
        new Promise<object>((resolve) => {
          finish = resolve;
        })
    );
    (service as any).algodClient = {
      accountInformation: () => accountRequest(fetch),
    };
    const pending = service.getAccountRekeyInfo(ADDRESS, true);
    invalidateRekeyStatus();
    finish({ authAddr: { publicKey: AUTH_PUBLIC_KEY } });
    await pending;
    expect(
      (service as any).rekeyInfoCache.has(
        `${service.getCurrentNetworkId()}:${ADDRESS}`
      )
    ).toBe(false);
    fetch.mockResolvedValue({});
    await service.getAccountRekeyInfo(ADDRESS, true);
    expect(fetch).toHaveBeenCalledTimes(2);
    invalidateRekeyStatus();
    await service.getAccountRekeyInfo(ADDRESS, true);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  // TASK-458 (Codex pass C #3): provenance is stamped at issue, a cache hit
  // keeps its stamp, and an older request landing late can't replace a newer
  // cached answer.
  it('stamps each read at issue; a cache hit returns the same stamp', async () => {
    const { getRekeyObservation } = await import('../rekeyObservation');
    (service as any).algodClient = {
      accountInformation: () => accountRequest(async () => ({})),
    };
    const first = await service.getAccountRekeyInfo(ADDRESS, true);
    const cached = await service.getAccountRekeyInfo(ADDRESS, true);
    const fresh = await service.getAccountRekeyInfo(ADDRESS, true, true);
    expect(getRekeyObservation(first)).toBeDefined();
    expect(getRekeyObservation(cached)).toBe(getRekeyObservation(first));
    expect(getRekeyObservation(fresh)!.seq).toBeGreaterThan(
      getRekeyObservation(first)!.seq
    );
  });
  it('an older read landing late never replaces a newer cached answer', async () => {
    const finishers: ((info: object) => void)[] = [];
    (service as any).algodClient = {
      accountInformation: () =>
        accountRequest(
          () => new Promise<object>((resolve) => finishers.push(resolve))
        ),
    };
    const older = service.getAccountRekeyInfo(ADDRESS, true, true);
    const newer = service.getAccountRekeyInfo(ADDRESS, true, true);
    finishers[1]({ authAddr: { publicKey: AUTH_PUBLIC_KEY } });
    await newer;
    finishers[0]({});
    await older;
    const cached = await service.getAccountRekeyInfo(ADDRESS, true);
    expect(cached).toMatchObject({ isRekeyed: true, authAddress: AUTH_ADDR });
  });
  it('a balance refresh always reads authority fresh, bypassing the cache', async () => {
    const spy = jest
      .spyOn(service, 'getAccountRekeyInfo')
      .mockResolvedValue({ isRekeyed: false });
    (service as any).algodClient = makeAlgodProbe({
      amount: 0n,
      minBalance: 0n,
      assets: [],
    }).algodClient;
    await service.getAccountBalance(ADDRESS).catch(() => {});
    expect(spy).toHaveBeenCalledWith(ADDRESS, false, true);
  });
  it('isolates cached authority and late responses across network instances', async () => {
    const voi = NetworkService.getInstance(NetworkId.VOI_MAINNET);
    (voi as any).rekeyInfoCache.clear();
    const voiFetch = jest
      .fn()
      .mockResolvedValue({ authAddr: { publicKey: AUTH_PUBLIC_KEY } });
    (voi as any).algodClient = {
      accountInformation: () => accountRequest(voiFetch),
    };
    expect((await voi.getAccountRekeyInfo(ADDRESS, true)).isRekeyed).toBe(true);
    let finish!: (info: object) => void;
    voiFetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const pending = voi.getAccountRekeyInfo(ADDRESS, true, true);
    const algoFetch = jest.fn().mockResolvedValue({});
    (service as any).algodClient = {
      accountInformation: () => accountRequest(algoFetch),
    };
    expect(await service.getAccountRekeyInfo(ADDRESS, true)).toEqual({
      isRekeyed: false,
    });
    finish({ authAddr: { publicKey: AUTH_PUBLIC_KEY } });
    expect((await pending).isRekeyed).toBe(true);
    expect(await service.getAccountRekeyInfo(ADDRESS, true)).toEqual({
      isRekeyed: false,
    });
    expect(algoFetch).toHaveBeenCalledTimes(1);
    expect(voiFetch).toHaveBeenCalledTimes(2);
  });

  it('bounds aggregate staleness to one TTL with an almost-expired network entry', async () => {
    jest.useFakeTimers();
    const status = new NetworkRekeyStatusService();
    status.setNetworks([NetworkId.ALGORAND_MAINNET]);
    jest.spyOn(NetworkService, 'getInstance').mockReturnValue(service);
    const fetch = jest
      .fn()
      .mockResolvedValue({ authAddr: { publicKey: AUTH_PUBLIC_KEY } });
    (service as any).algodClient = {
      accountInformation: () => accountRequest(fetch),
    };
    try {
      await service.getAccountRekeyInfo(ADDRESS, true);
      jest.advanceTimersByTime(REKEY_STATUS_TTL - 1);
      fetch.mockResolvedValue({});
      await status.ensure(ADDRESS);
      expect(
        status.get(ADDRESS).perNetwork[NetworkId.ALGORAND_MAINNET]
      ).toEqual({ status: 'self' });
      expect(fetch).toHaveBeenCalledTimes(2);
      jest.advanceTimersByTime(REKEY_STATUS_TTL);
      expect(
        status.get(ADDRESS).perNetwork[NetworkId.ALGORAND_MAINNET]
      ).toEqual({ status: 'unknown' });
    } finally {
      status.invalidate();
      jest.useRealTimers();
    }
  });

  it('returns a fresh cache entry without a network fetch (cache semantics preserved)', async () => {
    const cachedInfo = { isRekeyed: false };
    (service as any).rekeyInfoCache.set(
      `${service.getCurrentNetworkId()}:${ADDRESS}`,
      {
        info: cachedInfo,
        timestamp: Date.now(),
      }
    );
    let accountInfoCalls = 0;
    (service as any).algodClient = {
      accountInformation: () =>
        accountRequest(async () => {
          accountInfoCalls += 1;
          return { authAddr: { publicKey: AUTH_PUBLIC_KEY } };
        }),
    };

    const result = await service.getAccountRekeyInfo(ADDRESS);

    expect(result).toBe(cachedInfo);
    expect(accountInfoCalls).toBe(0);
  });
});

// TASK-440 #7: a stalled rekey lookup used to block balance publication, and
// every deduplicated refresh joined the stalled promise.
describe('NetworkService rekey lookups are bounded (TASK-440 #7)', () => {
  let service: NetworkService;
  const never = () => new Promise<never>(() => {});
  const TIMEOUT_MS = 15000;

  beforeEach(() => {
    jest.useFakeTimers();
    service = NetworkService.getInstance(NetworkId.ALGORAND_MAINNET);
    (service as any).assetParamsCache.clear();
    (service as any).rekeyInfoCache.clear();
    jest.spyOn(service as any, 'getMimirAssets').mockResolvedValue([]);
    jest.spyOn(service, 'isFeatureAvailable').mockReturnValue(true);
    jest
      .spyOn(AlgorandPriceService, 'getAssetPrices')
      .mockResolvedValue(new Map<number, number>([[0, 1.5]]));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('a stalled rekey accountInformation rejects at the deadline and caches nothing', async () => {
    (service as any).algodClient = {
      accountInformation: () => accountRequest(never),
    };

    const pending = service.getAccountRekeyInfo(ADDRESS, true);
    const rejected = expect(pending).rejects.toThrow(
      'rekey account info timed out'
    );
    await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
    await rejected;
    expect(
      (service as any).rekeyInfoCache.has(
        `${service.getCurrentNetworkId()}:${ADDRESS}`
      )
    ).toBe(false);
  });

  it('a stalled rekey timestamp lookup degrades to rekeyedAt undefined', async () => {
    (service as any).algodClient = {
      accountInformation: () =>
        accountRequest(async () => ({
          authAddr: { publicKey: AUTH_PUBLIC_KEY },
        })),
    };
    (service as any).indexerClient = {
      lookupAccountTransactions: () => ({
        txType: () => ({ limit: () => ({ do: never }) }),
      }),
    };

    const pending = service.getAccountRekeyInfo(ADDRESS);
    await jest.advanceTimersByTimeAsync(TIMEOUT_MS);

    await expect(pending).resolves.toEqual({
      isRekeyed: true,
      authAddress: AUTH_ADDR,
      rekeyedAt: undefined,
    });
  });

  it('getAccountBalance publishes with rekey unavailable when only the rekey fetch stalls', async () => {
    let calls = 0;
    (service as any).algodClient = {
      accountInformation: () =>
        accountRequest(
          // Call 1 = the balance snapshot; call 2 = rekey's own fetch (DR-1).
          () => {
            calls += 1;
            return calls === 1
              ? Promise.resolve({ amount: 5n, minBalance: 1n, assets: [] })
              : never();
          }
        ),
    };

    const pending = service.getAccountBalance(ADDRESS);
    await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
    const result = await pending;

    expect(calls).toBe(2);
    expect(result.rekeyInfo).toEqual({ isRekeyed: false, unavailable: true });
  });
});

describe('getAccountBalance when the token service fails', () => {
  const voi = NetworkService.getInstance(NetworkId.VOI_MAINNET);
  const arc200 = {
    assetType: 'arc200',
    contractId: 777,
    balance: '5000000',
    decimals: 6,
    name: 'Token',
    symbol: 'TKN',
  };
  let getAllAccountAssets: jest.SpyInstance;

  beforeEach(() => {
    getAllAccountAssets = jest.spyOn(
      (voi as any).mimirService,
      'getAllAccountAssets'
    );
    jest.spyOn(voi as any, 'getPricingData').mockResolvedValue({});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    (voi as any).assetParamsCache.clear();
    (voi as any).algodClient = makeAlgodProbe({
      amount: 9n,
      minBalance: 1n,
      assets: makeAssets(1),
    }).algodClient;
  });
  afterEach(() => jest.restoreAllMocks());

  it('returns the rest and says that tokens are missing, until a read succeeds', async () => {
    getAllAccountAssets.mockRejectedValueOnce(new Error('503'));
    const partials: AccountBalance[] = [];
    const failed = await voi.getAccountBalance(ADDRESS, {
      onPartial: (balance) => partials.push(balance),
    });
    expect(failed).toMatchObject({ amount: 9n, tokensUnavailable: true });
    expect(failed.assets.map((asset) => asset.assetId)).toEqual([1000]);
    expect(partials[0].tokensUnavailable).toBe(true);

    getAllAccountAssets.mockResolvedValueOnce([arc200]);
    const good = await voi.getAccountBalance(ADDRESS);
    expect(good).not.toHaveProperty('tokensUnavailable');
    expect(good.assets.map((asset) => asset.assetId)).toEqual([1000, 777]);
  });

  it('does not say so for an account with no tokens', async () => {
    getAllAccountAssets.mockResolvedValueOnce([]);
    const balance = await voi.getAccountBalance(ADDRESS);
    expect(balance).not.toHaveProperty('tokensUnavailable');
  });

  it('does not say so on a network without the token service', async () => {
    const algorand = NetworkService.getInstance(NetworkId.ALGORAND_MAINNET);
    expect((algorand as any).mimirService).toBeUndefined();
    jest.spyOn(algorand as any, 'getPricingData').mockResolvedValue({});
    (algorand as any).algodClient = makeAlgodProbe({
      amount: 1n,
      assets: [],
    }).algodClient;
    const balance = await algorand.getAccountBalance(ADDRESS);
    expect(balance).not.toHaveProperty('tokensUnavailable');
  });
});
