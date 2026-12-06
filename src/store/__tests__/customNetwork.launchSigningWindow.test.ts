/**
 * The window between launch and the background node check: a saved custom
 * network is selected before its node has been checked. Signing in that window
 * still reads the params through the genesis guard, so a node on another
 * chain fails with NetworkIdentityError and nothing is signed.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock(
  '@/platform',
  () => require('@/__tests__/fixtures/memoryPlatform').memoryPlatform
);
const mockFetch = jest.fn();
jest.mock('expo/fetch', () => ({
  fetch: (...args: unknown[]) => mockFetch(...args),
}));
jest.mock('@/utils/storage', () => ({
  AppStorage: {
    getSelectedNetwork: jest.fn(),
    saveSelectedNetwork: jest.fn().mockResolvedValue(undefined),
  },
}));
jest.mock('../walletStore', () => ({
  invalidateBalanceRequests: jest.fn(),
  useWalletStore: {
    getState: () => ({
      clearSingleNetworkCache: jest.fn().mockResolvedValue(undefined),
    }),
  },
}));
// The launch check is still pending for the whole test.
const mockAssertIdentity = jest.fn(() => new Promise<void>(() => {}));
jest.mock('@/services/network/nodeIdentity', () => ({
  ...jest.requireActual('@/services/network/nodeIdentity'),
  assertCustomNodeIdentity: () => mockAssertIdentity(),
}));

import { Buffer } from 'buffer';
import { memoryStores } from '@/__tests__/fixtures/memoryPlatform';
import {
  customEntry,
  FIXTURE_ALGOD_URL,
} from '@/__tests__/fixtures/customNetwork';
import { nodesAnswering } from '@/__tests__/fixtures/nodeFetch';
import { AppStorage } from '@/utils/storage';
import { NetworkService } from '@/services/network';
import { CUSTOM_NETWORKS_STORAGE_KEY } from '@/services/network/customNetworks';
import { NetworkIdentityError } from '@/types/network';
import { useNetworkStore } from '../networkStore';

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

it('signing on a saved custom network before its launch check settles still refuses a node on another chain', async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const entry = customEntry();
  memoryStores.plain.set(
    CUSTOM_NETWORKS_STORAGE_KEY,
    JSON.stringify({
      v: 1,
      networks: [{ ...entry, algodTokenSet: false, indexerTokenSet: false }],
    })
  );
  (AppStorage.getSelectedNetwork as jest.Mock).mockResolvedValue(entry.id);
  // The node answers as another chain.
  mockFetch.mockImplementation(
    nodesAnswering({ hash: Buffer.alloc(32, 1).toString('base64') })
  );

  await useNetworkStore.getState().initializeNetwork();
  await flush();
  expect(useNetworkStore.getState().currentNetwork).toBe(entry.id);
  expect(mockAssertIdentity).toHaveBeenCalled();

  await expect(
    NetworkService.getInstance(entry.id).getSuggestedParams()
  ).rejects.toBeInstanceOf(NetworkIdentityError);
  expect(mockFetch).toHaveBeenCalledWith(
    `${FIXTURE_ALGOD_URL}/v2/transactions/params`,
    expect.objectContaining({ redirect: 'manual' })
  );
});
