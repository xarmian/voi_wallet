/**
 * Token details outlive the app: a new launch asks the node only about assets
 * it has never seen. Only a built-in network's are kept, a bad entry is dropped
 * on its own, storage never holds a balance up, and a wipe leaves nothing.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import AsyncStorage from '@react-native-async-storage/async-storage';
import algosdk from 'algosdk';
import { PeraAssetMetadataService } from '@/services/assetMetadata/pera';
import AlgorandPriceService from '@/services/algorand-price';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';
import { NetworkId } from '@/types/network';
import { NetworkService } from '../index';
import { setCustomNetworks } from '../config';
import { customConfig } from '@/__tests__/fixtures/customNetwork';

const ADDRESS = algosdk.encodeAddress(new Uint8Array(32));
const ALGO = NetworkId.ALGORAND_MAINNET;
const KEY = `@voi_wallet_asset_params/${ALGO}`;

const holdings = (...ids: number[]) =>
  ids.map((id) => ({ assetId: BigInt(id), amount: 5n }));
const details = async (id: number): Promise<unknown> => ({
  params: { decimals: 6, name: `Asset ${id}`, unitName: `A${id}` },
});

/** The service as a new launch builds it: nothing in memory. */
function launch(id: NetworkId = ALGO): NetworkService {
  (NetworkService as any).instances.clear();
  const service = NetworkService.getInstance(id);
  jest.spyOn(service as any, 'getMimirAssets').mockResolvedValue([]);
  jest.spyOn(service, 'isFeatureAvailable').mockReturnValue(true);
  return service;
}

/** Point `service` at a fake node; returns the asset ids it is asked about. */
function useAlgod(
  service: NetworkService,
  assets: unknown[],
  answer: (id: number) => Promise<unknown> = details
): number[] {
  const asked: number[] = [];
  const readAccount = async () => ({ amount: 1n, minBalance: 0n, assets });
  (service as any).algodClient = {
    accountInformation: () => ({
      do: readAccount,
      exclude: () => ({ do: readAccount }),
    }),
    getAssetByID: (id: number) => ({
      do: () => {
        asked.push(id);
        return answer(id);
      },
    }),
  };
  return asked;
}

const flush = async () => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
};
const stored = async (key = KEY) => (await AsyncStorage.getItem(key)) ?? '';

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.mocked(AsyncStorage.setItem).mockClear();
  jest
    .spyOn(PeraAssetMetadataService.prototype, 'getVerifiedTiers')
    .mockResolvedValue(new Map());
  jest
    .spyOn(AlgorandPriceService, 'getAssetPrices')
    .mockResolvedValue(new Map([[0, 1.5]]));
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('a new launch looks up only the assets it has never seen', async () => {
  const first = launch();
  useAlgod(first, holdings(10, 11));
  const before = await first.getAccountBalance(ADDRESS);
  await flush();

  const second = launch();
  const asked = useAlgod(second, holdings(10, 11, 12));
  const after = await second.getAccountBalance(ADDRESS);
  expect(asked).toEqual([12]);
  expect(after.assets.slice(0, 2)).toEqual(before.assets);
  expect(after.assets).toHaveLength(3);
});

it('writes once per balance read, and not at all when nothing was learned', async () => {
  const service = launch();
  useAlgod(service, holdings(...Array.from({ length: 30 }, (_, i) => i + 1)));
  await service.getAccountBalance(ADDRESS);
  await flush();
  expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1);
  await service.getAccountBalance(ADDRESS);
  await flush();
  expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1);
});

it('drops a malformed entry and keeps the rest, with safe names', async () => {
  await AsyncStorage.setItem(
    KEY,
    JSON.stringify([
      ['1', 2, 'Good\u202e', 'GD'],
      ['2', 20, 'Too many decimals', ''],
      ['3', -1, 'Negative', ''],
      ['4', '6', 'Text decimals', ''],
      ['5', null, 'No decimals', ''],
      ['x', 6, 'Bad id', ''],
      null,
      { id: '6' },
      ['7', 0, 9, null],
    ])
  );
  const service = launch();
  const asked = useAlgod(service, holdings(1, 2, 3, 4, 5, 6, 7));
  const { assets } = await service.getAccountBalance(ADDRESS);
  expect(asked).toEqual([2, 3, 4, 5, 6]);
  expect(assets[0]).toMatchObject({
    decimals: 2,
    name: 'Good',
    unitName: 'GD',
  });
  expect(assets[6]).toMatchObject({ decimals: 0, name: undefined });
});

it.each(['not json', '{"1":6}', 'null'])(
  'an unreadable record (%s) is a cold start, and is replaced',
  async (raw) => {
    await AsyncStorage.setItem(KEY, raw);
    const service = launch();
    const asked = useAlgod(service, holdings(10));
    expect((await service.getAccountBalance(ADDRESS)).assets).toHaveLength(1);
    expect(asked).toEqual([10]);
    await flush();
    expect(JSON.parse(await stored())).toEqual([['10', 6, 'Asset 10', 'A10']]);
  }
);

it('a storage read that never answers holds the balance up for 2 s, once', async () => {
  jest.useFakeTimers();
  jest.mocked(AsyncStorage.getItem).mockReturnValueOnce(new Promise(() => {}));
  const service = launch();
  useAlgod(service, holdings(10));
  let done = false;
  const run = service.getAccountBalance(ADDRESS).then((balance) => {
    done = true;
    return balance;
  });
  await jest.advanceTimersByTimeAsync(1_900);
  expect(done).toBe(false);
  await jest.advanceTimersByTimeAsync(200);
  expect(done).toBe(true);
  expect((await run).assets).toHaveLength(1);

  // Nothing waits for it a second time: no timer is advanced here.
  await service.getAccountBalance(ADDRESS);
});

it('a late read does not overwrite what was learned meanwhile', async () => {
  jest.useFakeTimers();
  let answer!: (raw: string) => void;
  jest
    .mocked(AsyncStorage.getItem)
    .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  const service = launch();
  useAlgod(service, holdings(10));
  const run = service.getAccountBalance(ADDRESS);
  await jest.advanceTimersByTimeAsync(2_100);
  await run;

  answer(
    JSON.stringify([
      ['10', 3, 'Old', 'OLD'],
      ['11', 4, 'Kept', 'K'],
    ])
  );
  await flush();
  const asked = useAlgod(service, holdings(10, 11));
  const { assets } = await service.getAccountBalance(ADDRESS);
  expect(asked).toEqual([]);
  expect(assets.map((a) => [a.name, a.decimals])).toEqual([
    ['Asset 10', 6],
    ['Kept', 4],
  ]);
  // The write waited for the read, so neither side's entries are lost.
  expect(JSON.parse(await stored()).map((e: unknown[]) => e[0])).toEqual([
    '10',
    '11',
  ]);
});

it('a failing write does not fail the balance', async () => {
  jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('full'));
  const service = launch();
  useAlgod(service, holdings(10));
  expect((await service.getAccountBalance(ADDRESS)).assets).toHaveLength(1);
  await flush();
  useAlgod(service, holdings(10, 11));
  await service.getAccountBalance(ADDRESS);
  await flush();
  expect(JSON.parse(await stored())).toHaveLength(2);
});

it('neither path keeps an asset whose decimals are missing', async () => {
  const service = launch();
  const nameless = async () => ({ params: { name: 'No decimals' } });
  const asked = useAlgod(service, holdings(10), nameless);
  expect((await service.getAccountBalance(ADDRESS)).unresolvedAssets).toBe(1);
  expect(await service.getCachedAssetParams(10)).toBeNull();
  expect(await service.getCachedAssetParams(10)).toBeNull();
  expect(asked).toEqual([10, 10, 10]);
  await flush();
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
});

it('a single lookup is kept beside what is stored', async () => {
  await AsyncStorage.setItem(KEY, JSON.stringify([['1', 2, 'One', 'ONE']]));
  const service = launch();
  useAlgod(service, []);
  expect(await service.getCachedAssetParams(10)).toMatchObject({ decimals: 6 });
  await flush();
  expect(JSON.parse(await stored())).toEqual([
    ['1', 2, 'One', 'ONE'],
    ['10', 6, 'Asset 10', 'A10'],
  ]);
});

it('keeps the 5,000 newest entries', async () => {
  await AsyncStorage.setItem(
    KEY,
    JSON.stringify(
      Array.from({ length: 5_000 }, (_, i) => [String(i + 1), 6, '', ''])
    )
  );
  const service = launch();
  useAlgod(service, holdings(9_999));
  await service.getAccountBalance(ADDRESS);
  await flush();
  const kept = JSON.parse(await stored());
  expect(kept).toHaveLength(5_000);
  expect(kept[0][0]).toBe('2');
  expect(kept.at(-1)[0]).toBe('9999');
});

it('stores nothing for a custom network', async () => {
  const custom = customConfig();
  setCustomNetworks([custom]);
  try {
    const service = launch(custom.id);
    expect(service.getCurrentNetwork().kind).toBe('custom');
    useAlgod(service, holdings(10));
    expect((await service.getAccountBalance(ADDRESS)).assets).toHaveLength(1);
    await service.getCachedAssetParams(11);
    await flush();
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  } finally {
    setCustomNetworks([]);
  }
});

describe('a wipe', () => {
  it('empties the memory too', async () => {
    const service = launch();
    useAlgod(service, holdings(10));
    await service.getAccountBalance(ADDRESS);
    runWipeResets();
    const asked = useAlgod(service, holdings(10));
    await service.getAccountBalance(ADDRESS);
    expect(asked).toEqual([10]);
  });

  it('nothing read before it, or while it runs, is written after it', async () => {
    const service = launch();
    let answer!: () => void;
    useAlgod(
      service,
      holdings(10),
      (id) => new Promise((resolve) => (answer = () => resolve(details(id))))
    );
    const run = service.getAccountBalance(ADDRESS);
    await flush();
    openWipeWindow();
    runWipeResets();
    useAlgod(service, holdings(11));
    await service.getAccountBalance(ADDRESS);
    closeWipeWindow();
    answer();
    await run;
    await flush();
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    expect((service as any).assetParamsCache.size).toBe(0);
  });
});
