/**
 * Backup carries the Experimental flags a person turned on, including
 * Staking; a backup made before Staking existed restores it as off.
 *
 * SECURITY NOTE: no key material; storage is the AsyncStorage jest mock.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import AsyncStorage from '@react-native-async-storage/async-storage';
import { collectExperimental } from '../collectors';
import { restoreExperimental } from '../restorers';

const KEY = 'experimental-features';

beforeEach(async () => {
  await AsyncStorage.clear();
});

it('collects the staking flag', async () => {
  await AsyncStorage.setItem(
    KEY,
    JSON.stringify({
      state: {
        swapEnabled: false,
        messagingEnabled: true,
        stakingEnabled: true,
      },
      version: 0,
    })
  );
  await expect(collectExperimental()).resolves.toEqual({
    swapEnabled: false,
    messagingEnabled: true,
    stakingEnabled: true,
  });
});

it('collects staking as off when nothing is stored', async () => {
  await expect(collectExperimental()).resolves.toEqual({
    swapEnabled: false,
    messagingEnabled: false,
    stakingEnabled: false,
  });
});

it('restores the staking flag', async () => {
  await restoreExperimental({
    swapEnabled: true,
    messagingEnabled: false,
    stakingEnabled: true,
  });
  const stored = JSON.parse((await AsyncStorage.getItem(KEY)) ?? '{}');
  // The developer flags are not in a backup: they keep this device's values
  // (off here).
  expect(stored.state).toEqual({
    swapEnabled: true,
    messagingEnabled: false,
    stakingEnabled: true,
    allowUnsupportedNetworks: false,
    showTestNetworks: false,
  });
});

it('restores a backup made before staking existed with staking off', async () => {
  await restoreExperimental({ swapEnabled: true, messagingEnabled: true });
  const stored = JSON.parse((await AsyncStorage.getItem(KEY)) ?? '{}');
  expect(stored.state.stakingEnabled).toBe(false);
});
