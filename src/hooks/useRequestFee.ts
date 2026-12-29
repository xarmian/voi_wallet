import { useCallback, useEffect, useState } from 'react';
import type { UnifiedTransactionRequest } from '@/services/transactions/unifiedSigner';
import type { NetworkId } from '@/types/network';

/**
 * The fee of the transaction the signer builds from these params on
 * `networkId`, from the same builder. Pass one kind of params, or none when
 * there is nothing to price. The fee belongs to that exact params object, so
 * keep the object stable: a new one is priced again. The network and builder
 * modules load lazily, so a screen using this hook keeps its import graph.
 */
export function useRequestFee(
  {
    keyregParams,
    applParams,
  }: Pick<UnifiedTransactionRequest, 'keyregParams' | 'applParams'>,
  networkId: NetworkId
): { fee: number | undefined; error: unknown; reload: () => void } {
  const params = keyregParams ?? applParams;
  const [attempt, setAttempt] = useState(0);
  const [priced, setPriced] = useState<{
    params: typeof params;
    networkId: NetworkId;
    attempt: number;
    fee?: number;
    error?: unknown;
  }>();

  useEffect(() => {
    if (!keyregParams && !applParams) return;
    const key = { params: keyregParams ?? applParams, networkId, attempt };
    let cancelled = false;
    (async () => {
      try {
        const [
          { NetworkService },
          { buildKeyregTransaction, buildApplTransaction },
        ] = await Promise.all([
          import('@/services/network'),
          import('@/services/transactions/keyregAppl'),
        ]);
        const service = NetworkService.getInstance(networkId);
        const txn = keyregParams
          ? await buildKeyregTransaction(keyregParams, service, networkId)
          : await buildApplTransaction(applParams!, service, networkId);
        if (!cancelled) setPriced({ ...key, fee: Number(txn.fee) });
      } catch (error) {
        if (!cancelled) setPriced({ ...key, error });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [keyregParams, applParams, networkId, attempt]);

  const reload = useCallback(() => setAttempt((count) => count + 1), []);
  const current =
    params &&
    priced?.params === params &&
    priced.networkId === networkId &&
    priced.attempt === attempt
      ? priced
      : undefined;
  return { fee: current?.fee, error: current?.error, reload };
}
