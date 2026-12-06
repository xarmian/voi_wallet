/**
 * Airgap signing isn't offered on a custom network: an offline signer can't
 * check a person-supplied node, and it refuses genesis hashes it doesn't know.
 */
jest.mock('../../secure/keyManager', () => ({ SecureKeyManager: {} }));
let mockActive = 'voi-mainnet';
jest.mock('../../network', () => ({
  NetworkService: {
    getInstance: () => ({ getCurrentNetworkId: () => mockActive }),
  },
}));

import { RemoteSignerServiceClass } from '../index';
import { makeAccount, paymentTxn } from '@/__tests__/fixtures/algorand';
import { customConfig } from '@/__tests__/fixtures/customNetwork';
import { setCustomNetworks } from '@/services/network/config';

const SIGNER = makeAccount('remote-custom');
const custom = customConfig();

beforeEach(() => setCustomNetworks([custom]));
afterEach(() => setCustomNetworks([]));

it('refuses to build a request on a custom network', async () => {
  await expect(
    RemoteSignerServiceClass.getInstance().createSigningRequest(
      [paymentTxn(SIGNER.addr, { amount: 1 })],
      [SIGNER.addr],
      { networkId: custom.id }
    )
  ).rejects.toThrow("Airgap signing isn't available on custom networks.");
});

it('refuses when the active custom network is implied', async () => {
  mockActive = custom.id;
  await expect(
    RemoteSignerServiceClass.getInstance().createSigningRequest(
      [paymentTxn(SIGNER.addr, { amount: 1 })],
      [SIGNER.addr]
    )
  ).rejects.toThrow("Airgap signing isn't available on custom networks.");
  mockActive = 'voi-mainnet';
});

it('still builds a request on a built-in network', async () => {
  await expect(
    RemoteSignerServiceClass.getInstance().createSigningRequest(
      [paymentTxn(SIGNER.addr, { amount: 1 })],
      [SIGNER.addr],
      { networkId: 'voi-mainnet' }
    )
  ).resolves.toEqual(expect.objectContaining({ t: 'req' }));
});
