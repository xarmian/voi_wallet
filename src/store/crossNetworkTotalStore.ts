import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';

/** "Show total across networks" (Settings > Network): a UI preference. */
export const CROSS_NETWORK_TOTAL_KEY = '@wallet-cross-network-total';

interface CrossNetworkTotalState {
  /** Off by default; while off nothing is fetched for the total. */
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
}

export const useCrossNetworkTotalStore = create<CrossNetworkTotalState>()(
  persist(
    (set) => ({
      enabled: false,
      setEnabled: (enabled: boolean) => set({ enabled }),
    }),
    {
      name: CROSS_NETWORK_TOTAL_KEY,
      storage: createJSONStorage(() => AsyncStorage),
    }
  )
);
