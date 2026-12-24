/**
 * Token Image Utilities
 * Helper functions for resolving token images from SwapToken objects
 */

import { SwapToken } from '@/services/swap/types';
import { getNetworkConfig } from '@/services/network/config';
import { getActiveNetworkId } from '@/services/network/activeNetwork';
import type { NetworkId } from '@/types/network';

export type TokenImageSource =
  { type: 'uri'; uri: string } | { type: 'local'; source: any } | null;

/**
 * Get the image source for a SwapToken with priority:
 * 1. For the native token (id === 0): the network's bundled image, as a
 *    provider's link for it may be dead
 * 2. logoUrl from API (if not null/undefined/blank)
 * 3. null (no image available)
 */
export function getTokenImageSource(
  token: SwapToken,
  networkId?: NetworkId
): TokenImageSource {
  // Priority 1: The bundled native token image. A custom network has none.
  if (token.id === 0) {
    const network = networkId ?? (getActiveNetworkId() as NetworkId);
    const { nativeTokenImage } = getNetworkConfig(network);
    if (nativeTokenImage !== undefined) {
      return { type: 'local', source: nativeTokenImage };
    }
  }

  // Priority 2: Use logoUrl if available
  if (
    token.logoUrl != null &&
    typeof token.logoUrl === 'string' &&
    token.logoUrl.trim() !== ''
  ) {
    return { type: 'uri', uri: token.logoUrl };
  }

  // Priority 3: No image available
  return null;
}
