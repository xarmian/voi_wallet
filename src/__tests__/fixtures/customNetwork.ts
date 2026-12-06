/**
 * A custom network entry for tests: a genesis hash no built-in has, https
 * nodes, and the id derived from the hash as the app derives it.
 */
import { Buffer } from 'buffer';
import {
  buildCustomNetworkConfig,
  customNetworkId,
  type CustomNetworkEntry,
} from '@/services/network/config';
import type { NetworkConfiguration } from '@/types/network';

export const FIXTURE_GENESIS_HASH = Buffer.alloc(32, 7).toString('base64');
export const FIXTURE_GENESIS_ID = 'fixture-v1';
export const FIXTURE_ALGOD_URL = 'https://algod.fixture.example';
export const FIXTURE_INDEXER_URL = 'https://indexer.fixture.example';

export function customEntry(
  overrides: Partial<CustomNetworkEntry> = {}
): CustomNetworkEntry {
  const genesisHash = overrides.genesisHash ?? FIXTURE_GENESIS_HASH;
  return {
    id: customNetworkId(genesisHash),
    name: 'Fixture',
    nativeToken: 'FIX',
    genesisId: FIXTURE_GENESIS_ID,
    genesisHash,
    algodUrl: FIXTURE_ALGOD_URL,
    indexerUrl: FIXTURE_INDEXER_URL,
    ...overrides,
  };
}

export function customConfig(
  overrides: Partial<CustomNetworkEntry> = {}
): NetworkConfiguration {
  return buildCustomNetworkConfig(customEntry(overrides));
}

/** A second, distinct fixture chain. */
export function otherCustomConfig(n = 9): NetworkConfiguration {
  return customConfig({
    name: `Other ${n}`,
    genesisHash: Buffer.alloc(32, n).toString('base64'),
  });
}
