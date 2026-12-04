/**
 * Post-quantum accounts are not an experimental feature: the store declares
 * no setting for them. An older install's persisted value can still be merged
 * back on hydration; nothing reads it.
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
