import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import {
  friendLabel,
  labelText,
  safeNetworkName,
  verifiedEnvoiName,
} from '@/utils/friendLabel';
import { useEffect, useState } from 'react';
import { getNameProvider } from '@/services/names';
import { useNetworkFriends } from '@/store/friendsStore';
import { useWalletStore } from '@/store/walletStore';
import { safeDappText } from '@/utils/dappText';
import { formatAddress } from '@/utils/address';

export function useMemberNames(addresses: string[]) {
  const friends = useNetworkFriends(messagingNetworkId());
  const accounts = useWalletStore((s) => s.wallet?.accounts);
  const [remote, setRemote] = useState(new Map<string, string>());
  const names = new Map<string, string>();
  const local = new Map<string, string>();
  for (const friend of friends) {
    const name = safeDappText(verifiedEnvoiName(friend));
    if (name) names.set(friend.address, name);
    if (friend.nickname)
      local.set(friend.address, labelText(friendLabel(friend, friend.address)));
  }
  for (const { address, label } of accounts ?? []) {
    const saved = safeDappText(safeNetworkName(label));
    if (saved) {
      names.set(address, saved);
      local.delete(address);
    }
  }
  const query = JSON.stringify(
    [...new Set(addresses)].filter((a) => !names.has(a)).sort()
  );
  useEffect(() => {
    if (query === '[]') return;
    let active = true;
    getNameProvider(messagingNetworkId())
      ?.getNames(JSON.parse(query))
      .then((results) => {
        if (!active) return;
        setRemote((old) => {
          const next = new Map(old);
          results.forEach((record, address) => {
            next.set(address, safeDappText(safeNetworkName(record?.name)));
          });
          return next;
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [query]);
  // Only a name this wallet saved stands alone: others can look alike.
  return (
    address: string,
    options?: { bare?: boolean; found?: string; network?: boolean }
  ) => {
    const saved =
      (!options?.network && local.get(address)) || names.get(address);
    if (saved) return saved;
    const short = formatAddress(address);
    const other =
      safeDappText(safeNetworkName(options?.found)) || remote.get(address);
    if (!other) return short;
    return options?.bare ? other : `${other} (${short})`;
  };
}
