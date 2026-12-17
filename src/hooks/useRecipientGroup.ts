import { useGroupThread, type GroupRow } from '@/store/groupsStore';

// The active account's group at this address, while it is still a member.
// Hidden groups are still recognizable when their address is pasted.
export function useRecipientGroup(address: string): GroupRow | null {
  const row = useGroupThread(address);
  return row?.membership === 'member' ? row : null;
}
