import { useEffect, useState } from 'react';
import { getEnvoi } from '@/services/envoi';
import { useFriendsStore } from '@/store/friendsStore';
import { useWalletStore } from '@/store/walletStore';
import { formatAddress } from '@/utils/address';

export function useMemberNames(addresses: string[]) {
  const friends = useFriendsStore((s) => s.friends);
  const accounts = useWalletStore((s) => s.wallet?.accounts);
  const [remote, setRemote] = useState(new Map<string, string>());
  const names = new Map<string, string>();
  for (const a of accounts ?? []) if (a.label) names.set(a.address, a.label);
  for (const f of friends) if (f.envoiName) names.set(f.address, f.envoiName);
  const query = JSON.stringify(
    [...new Set(addresses)].filter((a) => !names.has(a)).sort()
  );
  useEffect(() => {
    if (query === '[]') return;
    let active = true;
    getEnvoi()
      ?.getNames(JSON.parse(query))
      .then((results) => {
        if (!active) return;
        setRemote((old) => {
          const next = new Map(old);
          results.forEach((record, address) => {
            if (record?.name) next.set(address, record.name);
          });
          return next;
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [query]);
  return (address: string) =>
    names.get(address) ?? remote.get(address) ?? formatAddress(address);
}
