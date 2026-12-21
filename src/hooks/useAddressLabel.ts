import { useEffect, useMemo } from 'react';
import { findFriendByAddress, useFriendsStore } from '@/store/friendsStore';
import { useWalletStore } from '@/store/walletStore';
import { canonicalAddress } from '@/utils/canonicalAddress';
import { friendLabel, safeNetworkName } from '@/utils/friendLabel';

export function useAddressLabel(address: string) {
  const friend = useFriendsStore((s) =>
    address ? findFriendByAddress(s.friends, address) : undefined
  );
  // The wallet's own account label outranks a nickname on the same address.
  const ownLabeled = useWalletStore((s) => {
    if (!address) return false;
    const key = canonicalAddress(address) ?? address;
    return !!s.wallet?.accounts?.some(
      (a) => a.address === key && !!safeNetworkName(a.label)
    );
  });
  const initialized = useFriendsStore((s) => s.isInitialized);
  const initialize = useFriendsStore((s) => s.initialize);
  useEffect(() => {
    if (address && !initialized) void initialize();
  }, [address, initialized, initialize]);
  return useMemo(
    () =>
      friendLabel(
        friend && ownLabeled ? { ...friend, nickname: undefined } : friend,
        address
      ),
    [friend, ownLabeled, address]
  );
}
