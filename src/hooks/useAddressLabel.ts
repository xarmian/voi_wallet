import { useEffect, useMemo } from 'react';
import { findFriendByAddress, useFriendsStore } from '@/store/friendsStore';
import { friendLabel } from '@/utils/friendLabel';

export function useAddressLabel(address: string) {
  const friend = useFriendsStore((s) =>
    address ? findFriendByAddress(s.friends, address) : undefined
  );
  const initialized = useFriendsStore((s) => s.isInitialized);
  const initialize = useFriendsStore((s) => s.initialize);
  useEffect(() => {
    if (address && !initialized) void initialize();
  }, [address, initialized, initialize]);
  return useMemo(() => friendLabel(friend, address), [friend, address]);
}
