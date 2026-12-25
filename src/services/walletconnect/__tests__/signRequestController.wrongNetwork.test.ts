// A request whose transactions are for another network than its session ends
// before its review: nothing is shown to sign, the dApp is answered, and the
// person reads which networks differ.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import {
  chainIdFor,
  DEFAULT_NETWORK_ID,
  getNetworkConfig,
} from '@/services/network/config';
import { AccountType } from '@/types/wallet';
import { HandledStore } from '../handledStore';
import { RequestCoordinator } from '../requestCoordinator';
import { requestRefFor } from '../requestRefs';
import {
  SignRequestController,
  type SignRequestSurface,
} from '../signRequestController';
import {
  ALGORAND,
  VOI,
  hashWithIdOf,
  missingHash,
  owner,
  signedOn,
  undecodable,
  unknownHash,
  unsignedOn,
} from './groupFixtures';

const mockApproved = jest.fn<string[], [string, string]>();
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: {
    getInstance: () => ({
      getApprovedAccountsForChain: mockApproved,
      getActiveSessions: () => [],
    }),
  },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: { getInstance: () => ({}) },
}));
const mockAccounts = jest.fn();
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAllAccounts: () => mockAccounts() },
}));
jest.mock('@/services/auth/reviewGrant', () => ({
  reviewGrant: { leave: jest.fn(), revoke: jest.fn() },
  walletConnectRequestKey: () => 'key',
}));
jest.mock('@/services/auth/transactionAuthController', () => ({
  SIGNED_THEN_LAPSED_BATCH_MESSAGE: '',
}));
jest.mock('@/services/navigation/callbackRegistry', () => ({
  registerNavigationCallbacks: () => 'callback-id',
}));

const chain = (id: string) => chainIdFor(getNetworkConfig(id));
const rejectRequestV1 = jest.fn(async () => {});
const rejectRequestV2 = jest.fn(async () => {});
let coordinator: RequestCoordinator;

beforeEach(async () => {
  await AsyncStorage.clear();
  coordinator = new RequestCoordinator({
    store: new HandledStore(),
    transport: {
      rejectRequestV1,
      rejectRequestV2,
      rejectProposalV1: async () => {},
      rejectProposalV2: async () => {},
    },
  });
  mockAccounts.mockResolvedValue([
    { id: 'o', address: owner.addr, type: AccountType.STANDARD },
  ]);
  mockApproved.mockImplementation((_topic, chainId) => [
    `${chainId}:${owner.addr}`,
  ]);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  coordinator.__resetForTests();
  jest.restoreAllMocks();
  setActiveNetworkResolver(() => DEFAULT_NETWORK_ID);
});

/** Runs a request to its review or its end. */
async function open(
  chainId: number | string | undefined,
  group: string[],
  version: 1 | 2 = 1
) {
  const requestEvent = {
    id: 7,
    topic: 'topic',
    params: {
      chainId,
      request: {
        method: 'algo_signTxn',
        params: [group.map((txn) => ({ txn }))],
      },
    },
  };
  await coordinator.admit(requestRefFor(requestEvent, version));
  const surface = {
    presentReview: jest.fn(),
    presentError: jest.fn(),
    adoptNavigation: jest.fn(),
    takeNext: jest.fn(async () => ({ request: null, remaining: 0 })),
    leave: jest.fn(),
  } satisfies SignRequestSurface;
  await new SignRequestController({
    requestEvent,
    version,
    surface,
    coordinator,
  }).start();
  // The answer is recorded, then sent, without the caller waiting for it.
  for (let i = 0; i < 40; i++) await Promise.resolve();
  return surface;
}

const FOR_VOI =
  'This connection is for Algorand, but the dApp sent a transaction for Voi Network. Nothing was signed.';
const FOR_ALGORAND =
  'This connection is for Voi Network, but the dApp sent a transaction for Algorand. Nothing was signed.';
const UNKNOWN_ON_VOI =
  "This connection is for Voi Network, but the dApp sent a transaction for a network this wallet doesn't know. Nothing was signed.";
const RECONNECT =
  ' To use Voi Network, disconnect, connect again and choose it.';

describe.each([
  ['a Voi transaction, Algorand session', 416001, [unsignedOn(VOI)], FOR_VOI],
  [
    'a Voi transaction, session that stated no network',
    4160,
    [unsignedOn(VOI)],
    FOR_VOI + RECONNECT,
  ],
  [
    'an Algorand transaction, Voi session',
    5656393,
    [unsignedOn(ALGORAND)],
    FOR_ALGORAND,
  ],
  [
    'a mixed group',
    5656393,
    [unsignedOn(VOI), unsignedOn(ALGORAND)],
    FOR_ALGORAND,
  ],
  [
    'a mixed group that differs in two ways',
    5656393,
    [unsignedOn(VOI), unsignedOn(ALGORAND), missingHash],
    FOR_ALGORAND,
  ],
  [
    'a pre-signed entry for the other network',
    5656393,
    [unsignedOn(VOI), signedOn(ALGORAND)],
    FOR_ALGORAND,
  ],
  ['a missing genesis hash', 5656393, [missingHash], UNKNOWN_ON_VOI],
  ['an unknown genesis hash', 5656393, [unknownHash], UNKNOWN_ON_VOI],
  [
    'the right hash with the wrong genesis ID',
    5656393,
    [hashWithIdOf(VOI, ALGORAND)],
    UNKNOWN_ON_VOI,
  ],
  [
    'an unknown network, session that stated no network',
    4160,
    [unknownHash],
    UNKNOWN_ON_VOI.replace('for Voi Network', 'for Algorand'),
  ],
] as [string, number, string[], string][])(
  '%s',
  (_name, chainId, group, message) => {
    it('ends before the review and answers the dApp', async () => {
      const surface = await open(chainId, group);
      expect(surface.presentReview).not.toHaveBeenCalled();
      expect(surface.presentError.mock.calls).toEqual([[message]]);
      expect(rejectRequestV1.mock.calls).toEqual([
        [7, 'Unsupported chains.', 'topic'],
      ]);
    });
  }
);

it('ends a v2 request for another network the same way', async () => {
  const surface = await open(chain(ALGORAND), [unsignedOn(VOI)], 2);
  expect(surface.presentReview).not.toHaveBeenCalled();
  expect(surface.presentError.mock.calls).toEqual([[FOR_VOI]]);
  expect(rejectRequestV2.mock.calls).toEqual([
    ['topic', 7, { code: 5100, message: 'Unsupported chains.' }],
  ]);
});

it('a matching request opens its review on Voi', async () => {
  setActiveNetworkResolver(() => VOI);
  const surface = await open(5656393, [unsignedOn(VOI), signedOn(VOI)]);
  expect(surface.presentError).not.toHaveBeenCalled();
  expect(surface.presentReview).toHaveBeenCalledTimes(1);
  const review = surface.presentReview.mock.calls[0][0];
  expect(review.networkId).toBe(VOI);
  expect(review.chainId).toBe(chain(VOI));
  expect(review.walletConnect.binding.networkId).toBe(VOI);
  expect(getNetworkConfig(review.networkId).nativeToken).toBe('VOI');
  expect(review.networkGate).toBeUndefined();
});

it('leaves bytes it cannot decode to the signer', async () => {
  const surface = await open(5656393, [undecodable, unsignedOn(VOI)]);
  expect(surface.presentReview).toHaveBeenCalledTimes(1);
});

it.each([undefined, 1, 416002])(
  'a session with chain id %s is refused without naming another protocol',
  async (chainId) => {
    const surface = await open(chainId, [unsignedOn(VOI)]);
    expect(surface.presentReview).not.toHaveBeenCalled();
    expect(surface.presentError).toHaveBeenCalledTimes(1);
    expect(surface.presentError.mock.calls[0][0]).not.toMatch(/v2/i);
    expect(rejectRequestV1).toHaveBeenCalledTimes(1);
  }
);
