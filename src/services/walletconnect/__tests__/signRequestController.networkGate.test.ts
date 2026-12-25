// A WalletConnect request for a network that isn't active is reviewed on its
// own review screen: the first review carries a switch-or-reject row, Switch
// finishes the network switch before the review content is presented, and
// signatures are not returned if the network changes again before they are.
// A chain the registry doesn't know is rejected as unsupported, with no prompt.
// Harness as in signRequestController.test.ts.
import {
  getActiveNetworkId,
  NetworkChangedError,
  setActiveNetworkResolver,
} from '@/services/network/activeNetwork';
import { Alert } from 'react-native';
import type { WalletTransaction } from '@/services/walletconnect';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  RequestCoordinator,
  EXIT_ANSWERS,
  type ExitReason,
  type RequestRef,
} from '../requestCoordinator';
import { HandledStore } from '../handledStore';
import { requestRefFor } from '../requestRefs';
import { reviewGrant } from '@/services/auth/reviewGrant';
import type { NavigationCallbacks } from '@/services/navigation/callbackRegistry';
import { AccountType } from '@/types/wallet';
import {
  makeAccount,
  paymentTxn,
  SUGGESTED_PARAMS,
} from '@/__tests__/fixtures/algorand';
import { getNetworkConfig } from '@/services/network/config';
import { VOI_CHAIN_DATA, ALGORAND_MAINNET_CHAIN_DATA } from './chainFixtures';
import { NetworkId } from '@/types/network';
import { customConfig } from '@/__tests__/fixtures/customNetwork';
import {
  SignRequestController,
  NavigationTargetGoneError,
  type SignRequestSurface,
} from '../signRequestController';

const mockRespond = jest.fn();
const mockApproveV1 = jest.fn();
const mockSwitchTurn = jest.fn();
let mockAvailable = (_id: string) => true;
const mockAccounts = jest.fn();
const mockReject = jest.fn();
const mockRejectV1 = jest.fn();
let mockApproved: string[];
let mockCallbacks: Required<NavigationCallbacks>;
const peerMetadata = {
  name: 'Fixture dApp',
  url: 'https://fixture.invalid',
  icons: ['fixture-icon'],
};

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: {
    getInstance: () => ({
      respondToRequest: mockRespond,
      getApprovedAccountsForChain: () => mockApproved,
      getActiveSessions: () => [
        { topic: 'other', peerMetadata: { name: 'Wrong dApp' } },
        { topic: 'fixture', peerMetadata },
      ],
    }),
  },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: {
    getInstance: () => ({ approveRequest: mockApproveV1 }),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAllAccounts: () => mockAccounts() },
}));
jest.mock('@/services/auth/reviewGrant', () => ({
  reviewGrant: { leave: jest.fn(), revoke: jest.fn() },
  walletConnectRequestKey: (topic: string, id: number | string) =>
    JSON.stringify([topic, String(id)]),
}));
jest.mock('@/services/auth/transactionAuthController', () => ({
  SIGNED_THEN_LAPSED_BATCH_MESSAGE: 'Signed result was not returned.',
}));
jest.mock('@/services/navigation/callbackRegistry', () => ({
  registerNavigationCallbacks: (callbacks: Required<NavigationCallbacks>) => {
    mockCallbacks = callbacks;
    return 'callback-id';
  },
}));
jest.mock('@/store/networkStore', () => ({
  useNetworkStore: {
    getState: () => ({ switchNetworkTurn: mockSwitchTurn }),
  },
}));
jest.mock('@/services/network/config', () => ({
  ...jest.requireActual('@/services/network/config'),
  isNetworkAvailable: (id: string) => mockAvailable(id),
}));
jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: jest.fn() },
}));

const owner = makeAccount('controller-owner');
const other = makeAccount('controller-other');
const account = {
  id: 'owner',
  address: owner.addr,
  type: AccountType.STANDARD,
  label: 'Owner',
};
const otherAccount = { ...account, id: 'other', address: other.addr };
// The bytes carry the genesis identity of the network the request is for.
const onNetwork = (id: string) => ({
  suggestedParams: {
    ...SUGGESTED_PARAMS,
    genesisID: getNetworkConfig(id).genesisId,
    genesisHash: new Uint8Array(
      Buffer.from(getNetworkConfig(id).genesisHash, 'base64')
    ),
  },
});
const paymentOn = (id: string, sender: string) =>
  Buffer.from(paymentTxn(sender, onNetwork(id)).toByte()).toString('base64');
const entriesOn = (id: string): WalletTransaction[] => [
  { txn: paymentOn(id, owner.addr), signers: [owner.addr] },
];
const event = () => ({
  id: 42,
  topic: 'fixture',
  params: {
    chainId: VOI_CHAIN_DATA.chainId as number | string | undefined,
    request: {
      method: 'algo_signTxn',
      params: [entriesOn(NetworkId.VOI_MAINNET)],
    },
  },
});
const signed = { signedTransactions: ['signed-fixture'] };
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
let coordinator: RequestCoordinator;
let store: HandledStore;
const answers: { recorded: boolean; reason: string; version: number }[] = [];
let durableAtPublish: boolean[];
let ref: RequestRef;

type TakeOutcome = 'empty' | 'advanced' | 'target-gone';
function fakeSurface(result: TakeOutcome = 'empty') {
  const calls: unknown[][] = [];
  const surface = {
    presentReview: jest.fn((params) => {
      calls.push(['review', params]);
    }),
    presentError: jest.fn((message) => {
      calls.push(['error', message]);
    }),
    adoptNavigation: jest.fn((nav) => {
      calls.push(['adopt', nav]);
    }),
    takeNext: jest.fn(async () => {
      calls.push(['takeNext']);
      if (result === 'target-gone') throw new NavigationTargetGoneError();
      return result === 'advanced'
        ? { request: { id: 'next' }, remaining: 1 }
        : { request: null, remaining: 0 };
    }),
    leave: jest.fn(() => {
      calls.push(['leave']);
    }),
  } satisfies SignRequestSurface;
  return { surface, calls };
}
async function setup(
  requestEvent: unknown = event(),
  version?: number,
  result?: TakeOutcome
) {
  const recording = fakeSurface(result);
  ref = requestRefFor(
    requestEvent as ReturnType<typeof event>,
    version === 1 ? 1 : 2
  );
  await coordinator.admit(ref);
  const controller = new SignRequestController({
    requestEvent,
    version,
    surface: recording.surface,
    coordinator,
  });
  return { ...recording, controller };
}
const expectAnswer = (
  reason: Exclude<ExitReason, 'session-ended'>,
  version = 2,
  recorded = true
) => {
  expect(answers).toEqual([
    { recorded, reason: EXIT_ANSWERS[reason].message, version },
  ]);
};

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  answers.length = 0;
  durableAtPublish = [];
  store = new HandledStore();
  const answer = async (request: RequestRef, message: string) => {
    const persisted = new HandledStore();
    await persisted.load();
    answers.push({
      recorded: persisted.isHandled(request),
      reason: message,
      version: request.version,
    });
  };
  coordinator = new RequestCoordinator({
    store,
    transport: {
      rejectRequestV2: async (topic, id, error) => {
        await answer({ version: 2, kind: 'request', topic, id }, error.message);
        await mockReject();
      },
      rejectRequestV1: async (id, message) => {
        await answer(
          { version: 1, kind: 'request', topic: 'fixture', id },
          message
        );
        await mockRejectV1();
      },
      rejectProposalV1: async () => {},
      rejectProposalV2: async () => {},
    },
  });
  jest.spyOn(RequestCoordinator, 'getInstance').mockReturnValue(coordinator);
  jest.spyOn(coordinator, 'settle');
  jest.spyOn(coordinator, 'sendError');
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockReject.mockReset().mockResolvedValue(undefined);
  mockRejectV1.mockReset().mockResolvedValue(undefined);
  mockAccounts.mockReset().mockResolvedValue([otherAccount, account]);
  mockApproved = [`${VOI_CHAIN_DATA.chainId}:${owner.addr}`];
  mockRespond.mockReset().mockImplementation(async () => {
    const persisted = new HandledStore();
    await persisted.load();
    durableAtPublish.push(persisted.isHandled(ref));
  });
  mockApproveV1.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  coordinator.__resetForTests();
  jest.restoreAllMocks();
});

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;
let active: string;
const algorandEvent = () => {
  const request = event();
  request.params.chainId = ALGORAND_MAINNET_CHAIN_DATA.chainId;
  request.params.request.params = [entriesOn(NetworkId.ALGORAND_MAINNET)];
  return request;
};

beforeEach(() => {
  active = VOI;
  setActiveNetworkResolver(() => active);
  mockAvailable = () => true;
  mockApproved = [`${ALGORAND_MAINNET_CHAIN_DATA.chainId}:${owner.addr}`];
  mockSwitchTurn.mockReset().mockImplementation(async (id: string) => {
    active = id;
  });
});

async function gated() {
  const h = await setup(algorandEvent());
  await h.controller.start();
  await flush();
  return h;
}

it('an inactive chain is reviewed on its own screen behind a switch-or-reject row', async () => {
  const h = await gated();
  expect(h.surface.presentReview).toHaveBeenCalledTimes(1);
  const params = h.surface.presentReview.mock.calls[0][0];
  expect(params.networkGate).toEqual({
    networkId: ALGO,
    activeNetworkId: VOI,
    canSwitch: true,
  });
  expect(params.walletConnect.binding.networkId).toBe(ALGO);
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(h.surface.presentError).not.toHaveBeenCalled();
  expect(mockSwitchTurn).not.toHaveBeenCalled();
});

it('the active chain has no network row', async () => {
  mockApproved = [`${VOI_CHAIN_DATA.chainId}:${owner.addr}`];
  const h = await setup();
  await h.controller.start();
  expect(h.surface.presentReview.mock.calls[0][0].networkGate).toBeUndefined();
});

it('Reject on the row answers the user-rejected code', async () => {
  await gated();
  await mockCallbacks.onReject();
  expectAnswer('declined');
  expect(EXIT_ANSWERS.declined).toEqual({
    code: 5000,
    message: 'User rejected.',
  });
  expect(mockSwitchTurn).not.toHaveBeenCalled();
});

it('Switch finishes the switch before the review content is presented', async () => {
  const h = await gated();
  const turn = deferred<void>();
  mockSwitchTurn.mockImplementation(async (id: string) => {
    await turn.promise;
    active = id;
  });
  const switching = mockCallbacks.onSwitchNetwork();
  await flush();
  expect(mockSwitchTurn).toHaveBeenCalledWith(ALGO);
  expect(h.surface.presentReview).toHaveBeenCalledTimes(1);
  turn.resolve();
  await switching;
  expect(h.surface.presentReview).toHaveBeenCalledTimes(2);
  const params = h.surface.presentReview.mock.calls[1][0];
  expect(params.networkGate).toBeUndefined();
  expect(params.walletConnect.binding.networkId).toBe(getActiveNetworkId());
  expect(params.walletConnect.ref).toEqual(ref);
});

it('a failed switch keeps the row with an inline error and Reject still answers', async () => {
  const h = await gated();
  mockSwitchTurn.mockRejectedValue(new Error('disk full'));
  await mockCallbacks.onSwitchNetwork();
  expect(h.surface.presentReview).toHaveBeenCalledTimes(2);
  const params = h.surface.presentReview.mock.calls[1][0];
  expect(params.networkGate).toEqual({
    networkId: ALGO,
    activeNetworkId: VOI,
    canSwitch: true,
    error: "Couldn't switch to Algorand. Try again, or reject the request.",
  });
  expect(active).toBe(VOI);
  await mockCallbacks.onReject();
  expectAnswer('declined');
});

it('signatures are not returned when the network changed after the switch', async () => {
  const h = await gated();
  await mockCallbacks.onSwitchNetwork();
  active = VOI;
  await mockCallbacks.onSuccess(signed);
  expect(mockRespond).not.toHaveBeenCalled();
  expectAnswer('lapsed');
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(h.surface.presentError).toHaveBeenCalledWith(
    'Request ended',
    new NetworkChangedError(VOI).message
  );
  expect(reviewGrant.revoke).toHaveBeenCalled();
  expect(h.surface.takeNext).toHaveBeenCalledTimes(1);
});

it('signatures are returned when the network still matches', async () => {
  await gated();
  await mockCallbacks.onSwitchNetwork();
  await mockCallbacks.onSuccess(signed);
  expect(mockRespond).toHaveBeenCalledWith(
    'fixture',
    42,
    signed.signedTransactions
  );
});

it('a chain not in the registry is rejected as unsupported with no prompt', async () => {
  const request = event();
  request.params.chainId = 'algorand:not-a-registered-chain';
  const h = await setup(request);
  await h.controller.start();
  await flush();
  expect(coordinator.settle).toHaveBeenCalledWith(ref, 'unsupported-chain');
  expect(EXIT_ANSWERS['unsupported-chain']).toEqual({
    code: 5100,
    message: 'Unsupported chains.',
  });
  expectAnswer('unsupported-chain');
  expect(h.surface.presentReview).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(mockSwitchTurn).not.toHaveBeenCalled();
});

it('a custom network chain is rejected as unsupported with no prompt, even when installed', async () => {
  const { setCustomNetworks, chainIdFor } = jest.requireActual(
    '@/services/network/config'
  );
  const custom = customConfig();
  setCustomNetworks([custom]);
  try {
    const request = event();
    request.params.chainId = chainIdFor(custom);
    const h = await setup(request);
    await h.controller.start();
    await flush();
    expect(coordinator.settle).toHaveBeenCalledWith(ref, 'unsupported-chain');
    expectAnswer('unsupported-chain');
    expect(h.surface.presentReview).not.toHaveBeenCalled();
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(mockSwitchTurn).not.toHaveBeenCalled();
  } finally {
    setCustomNetworks([]);
  }
});

it('a hidden network offers Reject only', async () => {
  mockAvailable = (id) => id !== ALGO;
  const h = await gated();
  expect(h.surface.presentReview.mock.calls[0][0].networkGate).toEqual({
    networkId: ALGO,
    activeNetworkId: VOI,
    canSwitch: false,
  });
  await mockCallbacks.onSwitchNetwork();
  expect(mockSwitchTurn).not.toHaveBeenCalled();
  expect(h.surface.presentReview).toHaveBeenCalledTimes(1);
});

it('Switch works from a review presented with no row, after a switch away', async () => {
  mockApproved = [`${VOI_CHAIN_DATA.chainId}:${owner.addr}`];
  const h = await setup();
  await h.controller.start();
  await flush();
  expect(h.surface.presentReview.mock.calls[0][0].networkGate).toBeUndefined();
  active = ALGO;
  await mockCallbacks.onSwitchNetwork();
  expect(mockSwitchTurn).toHaveBeenCalledWith(VOI);
  expect(active).toBe(VOI);
  expect(h.surface.presentReview).toHaveBeenCalledTimes(2);
  expect(h.surface.presentReview.mock.calls[1][0].networkGate).toBeUndefined();
  await mockCallbacks.onSuccess(signed);
  expect(mockRespond).toHaveBeenCalledWith(
    'fixture',
    42,
    signed.signedTransactions
  );
});

it('a failed switch from a review presented with no row shows its error', async () => {
  mockApproved = [`${VOI_CHAIN_DATA.chainId}:${owner.addr}`];
  const h = await setup();
  await h.controller.start();
  await flush();
  active = ALGO;
  mockSwitchTurn.mockRejectedValue(new Error('disk full'));
  await mockCallbacks.onSwitchNetwork();
  expect(h.surface.presentReview).toHaveBeenCalledTimes(2);
  expect(h.surface.presentReview.mock.calls[1][0].networkGate).toEqual({
    networkId: VOI,
    activeNetworkId: ALGO,
    canSwitch: true,
    error: "Couldn't switch to Voi Network. Try again, or reject the request.",
  });
  await mockCallbacks.onReject();
  expectAnswer('declined');
});
