/**
 * Display-only reads for the staking screens: a reward token's unit and a
 * gate's eligibility for the active account. Each result belongs to the
 * network and inputs it was read for, and is dropped when they change.
 */
import { useEffect, useState } from 'react';
import { NetworkService } from '@/services/network';
import type { Validator } from '@/services/reti/decode';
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
