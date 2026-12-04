import { useEffect, useState } from 'react';
import type { NetworkId } from '@/types/network';

/**
 * The fee one transaction from `sender` will pay on `networkId`, from the same
 * source the signing path uses: with a fee the request names, that fee plus a
 * post-quantum signer's surcharge; without one, the network estimate for this
 * sender (3x the minimum fee for a post-quantum signer). Undefined until it
 * resolves, or when it can't be read; the screen then shows what it showed
 * before. The network and fee modules load lazily, so a screen using this
 * hook keeps its import graph.
 */
export function useTransactionFeeEstimate(
  sender: string | undefined,
  networkId: NetworkId,
  requestFee?: number
): number | undefined {
  const [estimate, setEstimate] = useState<{
    key: string;
    fee: number;
  } | null>(null);
  const key = `${networkId}:${sender ?? ''}:${requestFee ?? ''}`;

  useEffect(() => {
    if (!sender) return;
    let cancelled = false;
    (async () => {
      try {
        const [{ NetworkService }, { falconSurcharge }] = await Promise.all([
          import('@/services/network'),
          import('@/services/transactions/pqFees'),
        ]);
        const networkService = NetworkService.getInstance(networkId);
        const fee = requestFee
          ? requestFee +
            Number(await falconSurcharge(networkService, sender, networkId))
          : await networkService.estimateTransactionFee(sender);
        if (!cancelled) setEstimate({ key, fee });
      } catch {
        // Unknown: the caller keeps its own fallback text.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sender, networkId, requestFee, key]);

  return estimate?.key === key ? estimate.fee : undefined;
}
