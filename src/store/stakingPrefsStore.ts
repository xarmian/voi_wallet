/**
 * Staking preferences kept on this install. `firstStakeAcknowledged` records
 * that the person has read the notes shown before their first stake, so they
 * show once.
 *
 * Not on the wipe's allow-list: Delete Everything removes the stored copy (a
 * wiped install is a new person), and the wipe reset clears the in-memory one.
 */
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';

export const STAKING_PREFS_KEY = 'staking-prefs';

// Hydration reads storage asynchronously. A read that a wipe overtakes returns
// nothing, so it can't restore an acknowledgement the wipe has just cleared.
const wipeAwareStorage = {
  getItem: async (name: string): Promise<string | null> => {
    const epoch = wipeEpoch();
    const value = await AsyncStorage.getItem(name);
    return wipedSince(epoch) ? null : value;
  },
  setItem: (name: string, value: string) => AsyncStorage.setItem(name, value),
  removeItem: (name: string) => AsyncStorage.removeItem(name),
};

interface StakingPrefsState {
  firstStakeAcknowledged: boolean;
  acknowledgeFirstStake: () => void;
}

export const useStakingPrefsStore = create<StakingPrefsState>()(
  persist(
    (set) => ({
      firstStakeAcknowledged: false,
      acknowledgeFirstStake: () => set({ firstStakeAcknowledged: true }),
    }),
    {
      name: STAKING_PREFS_KEY,
      storage: createJSONStorage(() => wipeAwareStorage),
    }
  )
);

// The reset writes `false` before the wipe lists general storage, and the
// sweep then removes the key.
registerWipeReset('staking-prefs', () => {
  useStakingPrefsStore.setState({ firstStakeAcknowledged: false });
});

export const useFirstStakeAcknowledged = () =>
  useStakingPrefsStore((state) => state.firstStakeAcknowledged);
