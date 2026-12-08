/**
 * The first-stake acknowledgement: unset on a new install, kept once given,
 * and forgotten by Delete Everything (in memory here; the sweep removes the
 * stored copy, since the key is not on the wipe's allow-list).
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import AsyncStorage from '@react-native-async-storage/async-storage';
import { isKeptKey } from '@/services/wipe/allowList';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';
import { STAKING_PREFS_KEY, useStakingPrefsStore } from '../stakingPrefsStore';

beforeEach(async () => {
  useStakingPrefsStore.setState({ firstStakeAcknowledged: false });
  await AsyncStorage.clear();
});

it('defaults to not acknowledged', () => {
  expect(useStakingPrefsStore.getInitialState().firstStakeAcknowledged).toBe(
    false
  );
  expect(useStakingPrefsStore.getState().firstStakeAcknowledged).toBe(false);
});

it('acknowledgeFirstStake sets the flag and persists it', async () => {
  useStakingPrefsStore.getState().acknowledgeFirstStake();
  expect(useStakingPrefsStore.getState().firstStakeAcknowledged).toBe(true);
  await new Promise((resolve) => setImmediate(resolve));
  const stored = await AsyncStorage.getItem('staking-prefs');
  expect(JSON.parse(stored ?? '{}').state.firstStakeAcknowledged).toBe(true);
});

it('reads a stored acknowledgement back on hydration', async () => {
  await AsyncStorage.setItem(
    'staking-prefs',
    JSON.stringify({ state: { firstStakeAcknowledged: true }, version: 0 })
  );
  await useStakingPrefsStore.persist.rehydrate();
  expect(useStakingPrefsStore.getState().firstStakeAcknowledged).toBe(true);
});

it('a hydration that a wipe overtakes does not restore the acknowledgement', async () => {
  await AsyncStorage.setItem(
    'staking-prefs',
    JSON.stringify({ state: { firstStakeAcknowledged: true }, version: 0 })
  );
  // The read starts, then a wipe runs before it completes.
  const hydrating = useStakingPrefsStore.persist.rehydrate();
  runWipeResets();
  await hydrating;
  expect(useStakingPrefsStore.getState().firstStakeAcknowledged).toBe(false);
});

it('writes nothing to storage while a wipe is running', async () => {
  // The wipe opens its window, runs the resets, then sweeps storage. Neither
  // the reset nor a late acknowledgement may recreate the key in that time.
  openWipeWindow();
  try {
    runWipeResets();
    useStakingPrefsStore.getState().acknowledgeFirstStake();
    await new Promise((resolve) => setImmediate(resolve));
    expect(await AsyncStorage.getItem('staking-prefs')).toBeNull();
  } finally {
    closeWipeWindow();
  }
});

it('is wiped by Delete Everything: not kept, and reset in memory', async () => {
  expect(STAKING_PREFS_KEY).toBe('staking-prefs');
  expect(isKeptKey(STAKING_PREFS_KEY)).toBe(false);
  useStakingPrefsStore.getState().acknowledgeFirstStake();
  const run = runWipeResets();
  expect(run.failed).toEqual([]);
  expect(useStakingPrefsStore.getState().firstStakeAcknowledged).toBe(false);
});
