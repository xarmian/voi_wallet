import { useEffect, useMemo, useRef, useState } from 'react';
import { getNameProvider, type NameInfo } from '@/services/names';
import { useCurrentNetwork } from '@/store/networkStore';

export const NAME_BATCH_SIZE = 20;
type Names = ReadonlyMap<string, NameInfo | null>;
const EMPTY_NAMES: Names = new Map();

/** Batches name lookups for transaction list rows as pages load. */
export function useAddressNames(addresses: readonly string[]): Names {
  const network = useCurrentNetwork();
  const scope = useMemo(
    () => ({ network, requested: new Set<string>() }),
    [network]
  );
  const active = useRef<typeof scope | null>(null);
  const [result, setResult] = useState<{
    scope: typeof scope;
    names: Names;
  } | null>(null);
  const addressKey = useMemo(
    () => [...new Set(addresses.filter(Boolean))].sort().join(','),
    [addresses]
  );

  // Only a network switch or unmount invalidates pending pages.
  useEffect(() => {
    active.current = scope;
    return () => {
      active.current = null;
    };
  }, [scope]);

  useEffect(() => {
    if (!addressKey) return;
    const provider = getNameProvider(scope.network);
    if (!provider) return;

    // Reserve addresses before starting requests, including across page changes.
    const missing = addressKey
      .split(',')
      .filter((address) => !scope.requested.has(address));
    for (const address of missing) scope.requested.add(address);

    for (let i = 0; i < missing.length; i += NAME_BATCH_SIZE) {
      const chunk = missing.slice(i, i + NAME_BATCH_SIZE);
      void provider.getNames(chunk).then(
        (names) => {
          if (active.current !== scope) return;
          for (const address of chunk) {
            if (!names.has(address)) scope.requested.delete(address);
          }
          if (!names.size) return;
          setResult((previous) => {
            const merged = new Map(
              previous?.scope === scope ? previous.names : EMPTY_NAMES
            );
            for (const [address, info] of names) merged.set(address, info);
            return { scope, names: merged };
          });
        },
        () => {
          for (const address of chunk) scope.requested.delete(address);
        }
      );
    }
  }, [addressKey, scope]);

  return result?.scope === scope ? result.names : EMPTY_NAMES;
}
