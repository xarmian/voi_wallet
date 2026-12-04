import { useEffect, useState } from 'react';
import { SecureKeyManager } from '@/services/secure/keyManager';
import type { NetworkId } from '@/types/network';

/**
 * Whether `address` signs with a post-quantum (Falcon) key on `networkId`,
 * from the signer's own route resolution: a falcon route, or a post-quantum
 * signer that can't sign here. 'loading' until the route resolves (and for no
 * address). Screens that build a group a Falcon signature can't meet (swaps,
 * claims) wait for `false` before they build anything.
 *
 * A lookup error reads false: this is a display gate, and the signer stays
 * the safety net (no batch path opts in, so a Falcon signer refuses there
 * before any key read).
 */
export function usePostQuantumSigner(
  address: string | undefined,
  networkId: NetworkId
): 'loading' | boolean {
  const [state, setState] = useState<{
    key: string;
    value: boolean;
  } | null>(null);
  const key = `${networkId}:${address ?? ''}`;

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    (async () => {
      let value = false;
      try {
        const route = await SecureKeyManager.resolveSigningRoute(
          address,
          networkId
        );
        value =
          route.kind === 'falcon' ||
          (route.kind === 'unavailable' && route.postQuantum === true);
      } catch {
        value = false;
      }
      if (!cancelled) setState({ key: `${networkId}:${address}`, value });
    })();
    return () => {
      cancelled = true;
    };
  }, [address, networkId]);

  if (!address || !state || state.key !== key) return 'loading';
  return state.value;
}
