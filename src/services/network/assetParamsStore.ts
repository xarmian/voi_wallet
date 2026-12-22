import type { NetworkConfiguration } from '@/types/network';
import type { AssetParams } from '@/types/wallet';
import { safeDappText } from '@/utils/dappText';
import { persistMap, type PersistedMap } from '@/utils/persistedMap';

export const ASSET_PARAMS_KEY_PREFIX = '@voi_wallet_asset_params/';
/** Android reads a storage row whole and fails past 2 MB. */
export const MAX_STORED_ASSETS = 5_000;
/** The most decimals the protocol lets a standard asset have. */
const MAX_ASA_DECIMALS = 19;

// An ASA's name and unit name are chosen by its creator: hand them out as safe
// text. A value that is empty once stripped stays unset, so callers' fallbacks
// still apply.
export const safeAssetText = (value: unknown): string | undefined =>
  safeDappText(value) || undefined;

function parseEntry(entry: unknown): [string, AssetParams][] {
  if (!Array.isArray(entry)) return [];
  const [id, decimals, name, unitName] = entry;
  if (typeof id !== 'string' || !/^[1-9]\d{0,19}$/.test(id)) return [];
  if (
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > MAX_ASA_DECIMALS
  )
    return [];
  return [
    [
      id,
      {
        decimals,
        name: safeAssetText(name),
        unitName: safeAssetText(unitName),
      },
    ],
  ];
}

/**
 * Keeps a network's asset details between launches. Undefined for a custom
 * network: its node can be pointed at another chain, where the same asset id
 * has other decimals.
 */
export function persistAssetParams(
  network: NetworkConfiguration,
  entries: Map<string, AssetParams>
): PersistedMap | undefined {
  if (network.kind === 'custom') return undefined;
  return persistMap({
    name: `assetParams:${network.id}`,
    key: `${ASSET_PARAMS_KEY_PREFIX}${network.id}`,
    entries,
    parse: (record) => {
      if (!Array.isArray(record)) throw new Error('unexpected record');
      return record.flatMap(parseEntry);
    },
    serialize: (all) =>
      [...all]
        .slice(-MAX_STORED_ASSETS)
        .map(([id, { decimals, name, unitName }]) => [
          id,
          decimals,
          name ?? '',
          unitName ?? '',
        ]),
  });
}
