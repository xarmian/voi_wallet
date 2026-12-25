/**
 * The app goes to the background while the wallet is still recording that the
 * person approved a signing request, before the answer is sent. The controller,
 * the coordinator with its store and the v1 connection are the real ones, on a
 * fake bridge. No key material: the keys are placeholders.
 */
jest.mock('@/platform', () => require('../v1/__tests__/fakeStorage').platform);
jest.mock(
  '@react-native-async-storage/async-storage',
  () => require('../v1/__tests__/fakeStorage').asyncStorage
);
const mockAccounts = jest.fn();
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAllAccounts: () => mockAccounts() },
}));
let mockApproved: string[] = [];
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: {
    getInstance: () => ({
      getApprovedAccountsForChain: () => mockApproved,
      getActiveSessions: () => [],
    }),
  },
}));
jest.mock('@/services/auth/transactionAuthController', () => ({
  SIGNED_THEN_LAPSED_BATCH_MESSAGE: 'Signed result was not returned.',
}));
jest.mock('@/services/auth/reviewGrant', () => ({
  reviewGrant: { leave: jest.fn(), revoke: jest.fn() },
  walletConnectRequestKey: (topic: string, id: number | string) =>
    JSON.stringify([topic, String(id)]),
}));
// Only the random source is replaced: the native one yields zeros under jest.
jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: async (count: number) =>
    new Uint8Array(jest.requireActual('crypto').randomBytes(count)),
}));

import { Buffer } from 'buffer';
import {
  makeAccount,
  paymentTxn,
  SUGGESTED_PARAMS,
} from '@/__tests__/fixtures/algorand';
import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import {
  DEFAULT_NETWORK_ID,
  getNetworkConfig,
} from '@/services/network/config';
import { getNavigationCallbacks } from '@/services/navigation/callbackRegistry';
import { AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import { ALGORAND_MAINNET_CHAIN_DATA } from './chainFixtures';
import { createCoordinatorTransport } from '../coordinatorTransport';
import { HandledStore } from '../handledStore';
import { RequestCoordinator } from '../requestCoordinator';
import { requestRefFor } from '../requestRefs';
import {
  SignRequestController,
  type SignRequestSurface,
} from '../signRequestController';
import { WalletConnectV1Connections } from '../v1';
import { FakeDapp, installFakeBridge } from '../v1/__tests__/fakeBridge';
import { hold, resetStorage } from '../v1/__tests__/fakeStorage';
import {
  appState,
  controlAppState,
  keyOf,
  ONLINE_UPDATE,
  settle,
  store,
  Wallet,
} from '../v1/__tests__/harness';

const A = 'topic-a';
const owner = makeAccount('v1-background-owner');
const { genesisId, genesisHash } = getNetworkConfig(NetworkId.ALGORAND_MAINNET);
const TXN = Buffer.from(
  paymentTxn(owner.addr, {
    suggestedParams: {
      ...SUGGESTED_PARAMS,
      genesisID: genesisId,
      genesisHash: new Uint8Array(Buffer.from(genesisHash, 'base64')),
    },
  }).toByte()
).toString('base64');
const REQUEST = {
  id: 7,
  topic: A,
  params: {
    chainId: 416001,
    request: {
      method: 'algo_signTxn',
      params: [[{ txn: TXN, signers: [owner.addr] }]],
    },
  },
};
const REF = requestRefFor(REQUEST, 1);
const SIGNED = {
  signedTransactions: ['signed-fixture'],
  reviewed: [{ signs: true }],
};
const ANSWER = expect.objectContaining({ id: 7, result: ['signed-fixture'] });
const ERROR = expect.objectContaining({ id: 7, error: expect.anything() });

describe('a signed v1 request whose approval is still being recorded', () => {
  let bridge: ReturnType<typeof installFakeBridge>['bridge'];
  let restore: () => void;
  let wallet: Wallet;
  let dapp: FakeDapp;
  let coordinator: RequestCoordinator;
  let surface: jest.Mocked<SignRequestSurface>;
  let holds: number;
  let onSuccess: (result: unknown) => Promise<void>;

  beforeEach(async () => {
    for (const level of ['log', 'warn', 'error'] as const)
      jest.spyOn(console, level).mockImplementation(() => {});
    resetStorage();
    controlAppState('active');
    setActiveNetworkResolver(() => NetworkId.ALGORAND_MAINNET);
    mockAccounts.mockResolvedValue([
      {
        id: 'owner',
        address: owner.addr,
        type: AccountType.STANDARD,
        label: 'Owner',
      },
    ]);
    mockApproved = [`${ALGORAND_MAINNET_CHAIN_DATA.chainId}:${owner.addr}`];
    ({ bridge, restore } = installFakeBridge());
    store({ [A]: keyOf(1) });
    wallet = new Wallet(bridge);
    jest
      .spyOn(WalletConnectV1Connections, 'getInstance')
      .mockReturnValue(wallet.connections);
    // Every hold that is taken, less every one that has ended.
    holds = 0;
    const takeHold = wallet.connections.holdSocket.bind(wallet.connections);
    jest.spyOn(wallet.connections, 'holdSocket').mockImplementation((topic) => {
      const release = takeHold(topic);
      let held = true;
      holds += 1;
      return () => {
        if (held) holds -= 1;
        held = false;
        release();
      };
    });
    coordinator = new RequestCoordinator({
      store: new HandledStore(),
      transport: createCoordinatorTransport(),
    });
    dapp = await wallet.dapp(`dapp-${A}`, keyOf(1));
    wallet.connections.start();
    await settle();
    surface = {
      presentReview: jest.fn(),
      presentError: jest.fn(),
      adoptNavigation: jest.fn(),
      takeNext: jest.fn(async () => ({ request: null, remaining: 0 })),
      leave: jest.fn(),
    };
    await coordinator.admit(REF);
    await new SignRequestController({
      requestEvent: REQUEST,
      version: 1,
      surface,
      coordinator,
    }).start();
    const [{ callbackId }] = surface.presentReview.mock.calls[0];
    onSuccess = getNavigationCallbacks(callbackId)!.onSuccess!;
  });
  afterEach(async () => {
    coordinator.__resetForTests();
    await wallet.close();
    setActiveNetworkResolver(() => DEFAULT_NETWORK_ID);
    restore();
    jest.restoreAllMocks();
  });

  /** Hands over the signatures, and leaves the app while that is recorded. */
  const leaveWhileRecording = async (options?: { fails: boolean }) => {
    const recording = hold('rowWrite', options);
    const handling = onSuccess(SIGNED);
    await recording.reached;
    appState('background');
    await settle();
    return { ...recording, handling };
  };
  const received = async () => (await dapp.received()).slice(1);

  it('keeps its socket, sends the signatures, and closes it then', async () => {
    const { release, handling } = await leaveWhileRecording();
    expect(wallet.openSockets()).toHaveLength(1);
    release();
    await settle();
    expect(await received()).toEqual([ANSWER]);
    expect(wallet.openSockets()).toEqual([]);
    expect(bridge.log.slice(-2).map(({ entry }) => entry)).toEqual([
      `pub dapp-${A}`,
      'close',
    ]);
    await handling;
    expect(surface.presentError).not.toHaveBeenCalled();
    expect(holds).toBe(0);
  });

  it('tells the dApp before the socket closes when it can not be recorded', async () => {
    const { release, handling } = await leaveWhileRecording({ fails: true });
    release();
    await settle();
    expect(await received()).toEqual([ERROR]);
    expect(wallet.openSockets()).toEqual([]);
    await handling;
    expect(holds).toBe(0);
  });

  it('tells the dApp before the socket closes when the network changed meanwhile', async () => {
    const { release, handling } = await leaveWhileRecording();
    setActiveNetworkResolver(() => NetworkId.VOI_MAINNET);
    release();
    await settle();
    expect(await received()).toEqual([ERROR]);
    expect(wallet.openSockets()).toEqual([]);
    await handling;
    expect(holds).toBe(0);
  });

  it('shows that the signatures were not sent when that fails, and holds nothing', async () => {
    const { release, handling } = await leaveWhileRecording();
    wallet.openSockets()[0].send = () => {
      throw new Error('Broken');
    };
    release();
    await handling;
    expect(surface.presentError).toHaveBeenCalledWith(
      "Couldn't send to the dApp",
      expect.any(String)
    );
    expect(await received()).toEqual([]);
    expect(wallet.openSockets()).toEqual([]);
    expect(holds).toBe(0);
  });

  it('sends the signatures on a new socket after a long time away', async () => {
    const { release, handling } = await leaveWhileRecording();
    const [old] = wallet.openSockets();
    old.send = () => {};
    const now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now + 60_000);
    appState('active');
    release();
    await handling;
    expect(await received()).toEqual([ANSWER]);
    expect(holds).toBe(0);
  });

  it.each([
    ['a wipe', () => wallet.connections.resetForWipe()],
    ['a disconnect', () => wallet.connections.disconnect(A)],
  ])('holds nothing open after %s', async (_name, end) => {
    const { release, handling } = await leaveWhileRecording();
    await end();
    expect(wallet.openSockets()).toEqual([]);
    release();
    await handling;
    expect(await dapp.received()).not.toContainEqual(ANSWER);
    expect((await dapp.received())[0]).toEqual(ONLINE_UPDATE);
    expect(holds).toBe(0);
  });
});
