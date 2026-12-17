import { useGroupsStore, type GroupRow } from '@/store/groupsStore';

// Hidden groups are still recognizable when their address is pasted.
export function useRecipientGroup(address: string): GroupRow | null {
  return useGroupsStore((state) => {
    const row = state.groups[address];
    return row?.membership === 'member' ? row : null;
  });
}
