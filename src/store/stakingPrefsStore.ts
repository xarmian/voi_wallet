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
import {
  isWipeWindowOpen,
  registerWipeReset,
  wipeEpoch,
  wipedSince,
} from '@/services/wipe/gate';

export const STAKING_PREFS_KEY = 'staking-prefs';

// Storage that a wipe can't be raced through. Hydration reads asynchronously,
// so a read that a wipe overtakes returns nothing and can't restore an
// acknowledgement the wipe has just cleared. And nothing is written while a
// wipe is running (its reset included), so the key can't be recreated after
// the sweep has listed storage.
const wipeAwareStorage = {
  getItem: async (name: string): Promise<string | null> => {
    const epoch = wipeEpoch();
    const value = await AsyncStorage.getItem(name);
    return wipedSince(epoch) ? null : value;
  },
  setItem: async (name: string, value: string): Promise<void> => {
    if (isWipeWindowOpen()) return;
    await AsyncStorage.setItem(name, value);
  },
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

// The reset clears the in-memory flag only: it runs inside the wipe window, so
// wipeAwareStorage writes nothing, and the sweep removes the stored key.
registerWipeReset('staking-prefs', () => {
  useStakingPrefsStore.setState({ firstStakeAcknowledged: false });
});

export const useFirstStakeAcknowledged = () =>
  useStakingPrefsStore((state) => state.firstStakeAcknowledged);
