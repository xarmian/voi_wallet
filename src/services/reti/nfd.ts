/**
 * Whether an address owns a segment of an NFD, for a validator that gates
 * entry that way, from the NFDomains API: the one host the network's config
 * pins. Asked only when the person taps "Check eligibility"; the request
 * carries the address and the validator's root NFD (public), nothing else
 * about the account, and nothing is kept. The answer only picks the value
 * offered to the contract, whose own check at the final simulate decides.
 *
 * Portions adapted from Réti (https://github.com/algorandfoundation/reti),
 * Copyright (c) 2024 Algorand Foundation, MIT License. See LICENSE.reti.txt.
 */
import { fetch as expoFetch } from 'expo/fetch';
import { getNetworkConfig } from '@/services/network/config';
import { withTimeout } from '@/utils/withTimeout';
import { READ_TIMEOUT_MS, RetiError } from './errors';

const MAX_UINT64 = (1n << 64n) - 1n;

/** The network's pinned NFDomains API host, or null. */
export function nfdApiUrlFor(networkId: string): string | null {
  try {
    return getNetworkConfig(networkId).capabilities.reti?.nfdApiUrl ?? null;
  } catch {
    return null;
  }
}

function appIdOf(value: unknown): bigint | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value);
  if (!/^[1-9][0-9]{0,19}$/.test(text)) return null;
  const id = BigInt(text);
  return id <= MAX_UINT64 ? id : null;
}

/**
 * The app id of a segment of `rootNfdAppId` that `address` owns, or 0n when
 * it owns none. Throws on a failed or slow request.
 */
export async function findOwnedNfdSegment(options: {
  apiUrl: string;
  rootNfdAppId: bigint;
  address: string;
  fetchImpl?: typeof fetch;
}): Promise<bigint> {
  const { apiUrl, rootNfdAppId, address } = options;
  const fetchImpl = options.fetchImpl ?? (expoFetch as unknown as typeof fetch);
  const url = new URL('/nfd/v2/search', apiUrl);
  url.searchParams.set('parentAppID', rootNfdAppId.toString());
  url.searchParams.set('owner', address);
  url.searchParams.set('state', 'owned');
  url.searchParams.set('view', 'brief');
  url.searchParams.set('limit', '1');
  // One deadline for the headers and the body: a stalled body times out too,
  // and the request is aborted then rather than left open.
  const controller = new AbortController();
  const body = await withTimeout(
    (async () => {
      const response = await fetchImpl(url.toString(), {
        method: 'GET',
        credentials: 'omit',
        // A redirect would take the request off the pinned host. React
        // Native's own fetch can't refuse one; expo/fetch hands a 3xx back
        // with 'manual', and it is refused below (not ok).
        redirect: 'manual',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok)
        throw new RetiError('readFailed', "Couldn't check with NFDomains.");
      return (await response.json()) as { nfds?: unknown };
    })(),
    READ_TIMEOUT_MS,
    () => {
      controller.abort();
      return new RetiError('timeout', 'NFDomains took too long to answer.');
    }
  );
  const records = Array.isArray(body?.nfds) ? body.nfds : [];
  for (const record of records as Record<string, unknown>[]) {
    const appId = appIdOf(record?.appID);
    if (appId === null) continue;
    if (record.owner !== undefined && record.owner !== address) continue;
    if (
      record.parentAppID !== undefined &&
      appIdOf(record.parentAppID) !== rootNfdAppId
    )
      continue;
    return appId;
  }
  return 0n;
}
