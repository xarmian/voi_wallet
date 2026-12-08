/**
 * Post-quantum accounts are not an experimental feature: the store declares
 * no setting for them. An older install's persisted value can still be merged
 * back on hydration; nothing reads it. Staking is an experimental feature,
 * off until the user turns it on.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import { useExperimentalStore } from '../experimentalStore';

it('declares no post-quantum setting or setter in its defaults', () => {
  const state = useExperimentalStore.getState();
  expect(state).not.toHaveProperty('postQuantumEnabled');
  expect(state).not.toHaveProperty('setPostQuantumEnabled');
});

it('has staking off by default, and setStakingEnabled turns it on and off', () => {
  const initial = useExperimentalStore.getInitialState();
  expect(initial.stakingEnabled).toBe(false);
  expect(useExperimentalStore.getState().stakingEnabled).toBe(false);

  useExperimentalStore.getState().setStakingEnabled(true);
  expect(useExperimentalStore.getState().stakingEnabled).toBe(true);
  useExperimentalStore.getState().setStakingEnabled(false);
  expect(useExperimentalStore.getState().stakingEnabled).toBe(false);
});
