/**
 * Display-only reads for the staking screens: a reward token's unit and a
 * gate's eligibility for the active account. Each result belongs to the
 * network and inputs it was read for, and is dropped when they change.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { NetworkService } from '@/services/network';
import type { Validator } from '@/services/reti/decode';
import { findOwnedNfdSegment, nfdApiUrlFor } from '@/services/reti/nfd';
import { loadGatingAssetIds, loadHeldAssets } from '@/services/reti/reads';
import { gatingRequirement, pickValueToVerify } from '@/services/reti/rules';
import { retiSourceFor } from '@/services/reti/source';
import { safeDappText } from '@/utils/signingSummary';
import type { NetworkId } from '@/types/network';

export interface TokenUnit {
  unit: string;
  name: string;
  decimals: number;
}

/** An asset's unit and decimals; null while unknown or for asset 0. */
export function useAssetUnit(
  networkId: NetworkId,
  assetId: bigint
): TokenUnit | null {
  const key = `${networkId}:${assetId}`;
  const [result, setResult] = useState<{ key: string; unit: TokenUnit | null }>(
    { key: '', unit: null }
  );
  useEffect(() => {
    // The node's cache takes a number; asset ids are far below 2^53.
    if (assetId === 0n || assetId > BigInt(Number.MAX_SAFE_INTEGER)) return;
    let live = true;
    NetworkService.getInstance(networkId)
      .getCachedAssetParams(Number(assetId))
      .then((params) => {
        if (!live || !params) return;
        setResult({
          key,
          unit: {
            unit: safeDappText(params.unitName || `#${assetId}`),
            name: safeDappText(params.name || `Asset #${assetId}`),
            decimals: params.decimals,
          },
        });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [networkId, assetId, key]);
  return result.key === key ? result.unit : null;
}

export type Eligibility =
  'none' | 'unchecked' | 'checking' | 'met' | 'notMet' | 'unknown';

/**
 * Whether the account meets the validator's entry requirement, from chain
 * reads (types 1 to 3). An NFD segment requirement (type 4) is left
 * unchecked. Display only: the contract's own check is the authority.
 */
export function useGatingEligibility(
  networkId: NetworkId,
  validator: Validator | undefined,
  address: string | undefined
): Eligibility {
  const type = validator ? gatingRequirement(validator.config).type : null;
  const key = `${networkId}:${validator?.id ?? ''}:${address ?? ''}`;
  const [result, setResult] = useState<{ key: string; value: Eligibility }>({
    key: '',
    value: 'checking',
  });
  useEffect(() => {
    if (!validator || !address) return;
    const requirement = gatingRequirement(validator.config);
    if (requirement.type === 'none' || requirement.type === 'nfdSegment')
      return;
    const source = retiSourceFor(networkId);
    if (!source) return;
    let live = true;
    Promise.all([
      loadHeldAssets(source, address),
      loadGatingAssetIds(source, requirement),
    ])
      .then(([held, qualifying]) => {
        if (!live) return;
        if (qualifying === null) {
          setResult({ key, value: 'unknown' });
          return;
        }
        const pick = pickValueToVerify(requirement, held, qualifying);
        setResult({ key, value: pick !== 0n ? 'met' : 'notMet' });
      })
      .catch(() => {
        if (live) setResult({ key, value: 'unknown' });
      });
    return () => {
      live = false;
    };
  }, [key, networkId, validator, address]);
  if (!validator || type === null || type === 'none') return 'none';
  if (type === 'nfdSegment' || !address) return 'unchecked';
  return result.key === key ? result.value : 'checking';
}

export type NfdCheckStatus =
  'unchecked' | 'checking' | 'met' | 'notMet' | 'error';

export interface NfdSegmentCheck {
  status: NfdCheckStatus;
  /** The owned segment's app id to offer the contract; 0 until met. */
  valueToVerify: bigint;
  /** Ask NFDomains, once per tap. */
  check: () => Promise<void>;
}

/**
 * An NFD segment requirement (type 4), checked with NFDomains only when
 * `check` is called, never on render. The answer belongs to the network,
 * validator and address it was asked for and is held in memory only.
 */
export function useNfdSegmentCheck(
  networkId: NetworkId,
  validator: Validator | undefined,
  address: string | undefined
): NfdSegmentCheck {
  const key = `${networkId}:${validator?.id ?? ''}:${address ?? ''}`;
  const current = useRef(key);
  useEffect(() => {
    current.current = key;
  }, [key]);
  const [result, setResult] = useState<{
    key: string;
    status: NfdCheckStatus;
    value: bigint;
  }>({ key: '', status: 'unchecked', value: 0n });

  const check = useCallback(async () => {
    const requirement = validator ? gatingRequirement(validator.config) : null;
    const apiUrl = nfdApiUrlFor(networkId);
    const asked = key;
    if (requirement?.type !== 'nfdSegment' || !address || !apiUrl) {
      setResult({ key: asked, status: 'error', value: 0n });
      return;
    }
    setResult({ key: asked, status: 'checking', value: 0n });
    try {
      const value = await findOwnedNfdSegment({
        apiUrl,
        rootNfdAppId: requirement.rootNfdAppId,
        address,
      });
      if (current.current !== asked) return;
      setResult({
        key: asked,
        status: value !== 0n ? 'met' : 'notMet',
        value,
      });
    } catch {
      if (current.current === asked)
        setResult({ key: asked, status: 'error', value: 0n });
    }
  }, [key, networkId, validator, address]);

  const mine = result.key === key;
  return {
    status: mine ? result.status : 'unchecked',
    valueToVerify: mine ? result.value : 0n,
    check,
  };
}
