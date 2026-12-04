/**
 * Post-quantum accounts are not an experimental feature: the store has no
 * setting for them.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import { useExperimentalStore } from '../experimentalStore';

it('has no post-quantum setting', () => {
  const state = useExperimentalStore.getState();
  expect(state).not.toHaveProperty('postQuantumEnabled');
  expect(state).not.toHaveProperty('setPostQuantumEnabled');
});
