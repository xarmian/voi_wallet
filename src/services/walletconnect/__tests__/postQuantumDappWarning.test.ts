/**
 * The one-time warning before a post-quantum account connects to or signs
 * for a dApp: one flag for the whole wallet, kept in general storage, cleared
 * from memory by Delete Everything. Also the warning's exact copy.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  POST_QUANTUM_DAPP_WARNING_BODY,
  POST_QUANTUM_DAPP_WARNING_TITLE,
} from '@/services/secure/falcon/postQuantum';

type WarningModule = typeof import('../postQuantumDappWarning');
type GateModule = typeof import('@/services/wipe/gate');

/** A fresh copy of the module (and the wipe gate it registers with). */
function load(): { warning: WarningModule; gate: GateModule } {
  let warning!: WarningModule;
  let gate!: GateModule;
  jest.isolateModules(() => {
    gate = require('@/services/wipe/gate');
    warning = require('../postQuantumDappWarning');
  });
  return { warning, gate };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.restoreAllMocks();
});

it('the warning copy reads exactly, with the fee multiplier', () => {
  expect(POST_QUANTUM_DAPP_WARNING_TITLE).toBe(
    'Post-quantum accounts with dApps'
  );
  expect(POST_QUANTUM_DAPP_WARNING_BODY).toBe(
    "Post-quantum accounts are new, and many dApps don't support them yet. A dApp request may fail, or cost more than the dApp shows: a post-quantum signature costs 3x the network minimum fee, so the wallet adds the extra fee to a dApp's transaction when it can. If a dApp doesn't work with this account, ask its team to add post-quantum support, or connect a standard account."
  );
});

it('is not acknowledged initially', async () => {
  const { warning } = load();
  await expect(warning.isPostQuantumDappWarningAcknowledged()).resolves.toBe(
    false
  );
});

it("acknowledging writes '1' under the key", async () => {
  const { warning } = load();
  await warning.acknowledgePostQuantumDappWarning();
  expect(warning.POST_QUANTUM_DAPP_WARNING_KEY).toBe(
    'voi_pq_dapp_warning_acknowledged'
  );
  await expect(
    AsyncStorage.getItem('voi_pq_dapp_warning_acknowledged')
  ).resolves.toBe('1');
  await expect(warning.isPostQuantumDappWarningAcknowledged()).resolves.toBe(
    true
  );
});

it('a fresh module import reads the stored flag', async () => {
  await load().warning.acknowledgePostQuantumDappWarning();
  const { warning } = load();
  await expect(warning.isPostQuantumDappWarningAcknowledged()).resolves.toBe(
    true
  );
});

it('a write failure still reads acknowledged in memory, and is swallowed', async () => {
  const { warning } = load();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('full'));
  await expect(
    warning.acknowledgePostQuantumDappWarning()
  ).resolves.toBeUndefined();
  await expect(warning.isPostQuantumDappWarningAcknowledged()).resolves.toBe(
    true
  );
  await expect(
    AsyncStorage.getItem('voi_pq_dapp_warning_acknowledged')
  ).resolves.toBeNull();
});

it('after a storage read of 1, later reads come from memory', async () => {
  await AsyncStorage.setItem('voi_pq_dapp_warning_acknowledged', '1');
  const { warning } = load();
  const getItem = jest.spyOn(AsyncStorage, 'getItem');
  await expect(warning.isPostQuantumDappWarningAcknowledged()).resolves.toBe(
    true
  );
  expect(getItem).toHaveBeenCalledTimes(1);
  await expect(warning.isPostQuantumDappWarningAcknowledged()).resolves.toBe(
    true
  );
  expect(getItem).toHaveBeenCalledTimes(1);
});

it('a storage read that resolves after a wipe reset reads false and is not kept', async () => {
  await AsyncStorage.setItem('voi_pq_dapp_warning_acknowledged', '1');
  const { warning, gate } = load();
  const pending = warning.isPostQuantumDappWarningAcknowledged();
  gate.runWipeResets();
  await expect(pending).resolves.toBe(false);
  // The flag stayed unset: the next read goes to storage again.
  await AsyncStorage.clear();
  const getItem = jest.spyOn(AsyncStorage, 'getItem');
  const callsBefore = getItem.mock.calls.length;
  await expect(warning.isPostQuantumDappWarningAcknowledged()).resolves.toBe(
    false
  );
  expect(getItem.mock.calls.length - callsBefore).toBe(1);
});

it('a storage read that starts in the wipe window, before the storage delete, reads false and is not kept', async () => {
  await AsyncStorage.setItem('voi_pq_dapp_warning_acknowledged', '1');
  const { warning, gate } = load();
  gate.openWipeWindow();
  gate.runWipeResets();
  await expect(warning.isPostQuantumDappWarningAcknowledged()).resolves.toBe(
    false
  );
  await AsyncStorage.clear();
  gate.closeWipeWindow();
  await expect(warning.isPostQuantumDappWarningAcknowledged()).resolves.toBe(
    false
  );
});

it('a read failure reads not acknowledged', async () => {
  const { warning } = load();
  jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('io'));
  await expect(warning.isPostQuantumDappWarningAcknowledged()).resolves.toBe(
    false
  );
});

it('the wipe reset clears the memory flag', async () => {
  const { warning, gate } = load();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('full'));
  await warning.acknowledgePostQuantumDappWarning();
  await expect(warning.isPostQuantumDappWarningAcknowledged()).resolves.toBe(
    true
  );
  gate.runWipeResets();
  await expect(warning.isPostQuantumDappWarningAcknowledged()).resolves.toBe(
    false
  );
});
