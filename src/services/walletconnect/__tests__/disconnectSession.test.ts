/**
 * `disconnectSession(topic)` ends the v2 session named by `topic` through the
 * sign client. The provider's own `disconnect()` takes no topic: it acts on
 * the session the provider picked at startup (or throws when it has none), so
 * it must never be the path that disconnects a session the user chose.
 *
 * Sessions are seeded through `approveSession`, the path a session approved
 * after launch takes into the service's bookkeeping.
 */
import { AccountMetadata, AccountType } from '@/types/wallet';
import { SecureKeyManager as Keys } from '@/services/secure/keyManager';
import { VOI_CHAIN_DATA } from './chainFixtures';
import { SessionProposal } from '../types';

jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: { getSigningInfo: jest.fn() },
}));

// index.ts imports AsyncStorage at load time; use the library's official jest
// mock so the native module resolves under the test runtime.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

// The SDK's session store: `keys` lists the topics it holds.
const mockSessionKeys: string[] = [];
const mockApprove = jest.fn(async (_args: { id: number }) => ({ topic: '' }));
const mockSignClientDisconnect = jest.fn(
  async (_args: { topic: string; reason: unknown }) => {}
);
const mockSignClient = {
  approve: mockApprove,
  reject: jest.fn(async () => undefined),
  disconnect: mockSignClientDisconnect,
  session: {
    get keys() {
      return [...mockSessionKeys];
    },
    get: (topic: string) => ({
      topic,
      namespaces: {},
      expiry: 2 ** 31,
      peer: { metadata: { name: 'dApp' } },
    }),
  },
};

// Mirrors UniversalProvider.disconnect() in @walletconnect/universal-provider
// 2.26.0: no arguments; throws without a provider session, otherwise
// disconnects the provider's own session topic.
const mockProvider: {
  client: typeof mockSignClient;
  session: { topic: string } | undefined;
  disconnect: jest.Mock<Promise<void>, []>;
} = {
  client: mockSignClient,
  session: undefined,
  disconnect: jest.fn(async () => {
    if (!mockProvider.session) {
      throw new Error('Please call connect() before enable()');
    }
    await mockSignClient.disconnect({
      topic: mockProvider.session.topic,
      reason: { code: 6000, message: 'User disconnected.' },
    });
  }),
};

jest.mock('../client', () => ({
  WalletConnectClient: {
    getInstance: () => ({ getProvider: () => mockProvider }),
  },
}));

// The real getSdkError, so the reason handed to the SDK is the one it defines;
// buildApprovedNamespaces echoes our supported namespaces (seeding only).
jest.mock('@walletconnect/utils', () => ({
  getSdkError: jest.requireActual('@walletconnect/utils').getSdkError,
  buildApprovedNamespaces: ({
    supportedNamespaces,
  }: {
    supportedNamespaces: unknown;
  }) => supportedNamespaces,
}));

jest.mock('@/store/experimentalStore', () => ({
  useExperimentalStore: {
    getState: () => ({ allowUnsupportedNetworks: false }),
  },
}));

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAllAccounts: jest.fn(async () => []) },
}));

jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: {
    getInstance: () => ({
      start: () => {},
      on: () => {},
      has: () => false,
      session: () => null,
      sessions: () => [],
    }),
  },
}));

import {
  WalletConnectRestartRequiredError,
  WalletConnectService,
} from '../index';
import { runWipeResets } from '@/services/wipe/gate';

const USER_DISCONNECTED = { code: 6000, message: 'User disconnected.' };

const account = {
  id: 'AAAA',
  address: 'AAAA',
  type: AccountType.STANDARD,
  label: 'Test',
  color: '#000000',
} as unknown as AccountMetadata;

const proposal = {
  id: 1,
  pairingTopic: 'pairing-topic',
  proposer: {
    publicKey: 'proposer-pk',
    metadata: { name: 'dApp', description: '', url: '', icons: [] },
  },
  requiredNamespaces: {
    algorand: { chains: [VOI_CHAIN_DATA.chainId], methods: [], events: [] },
  },
  expiryTimestamp: 0,
} as SessionProposal;

const service = (): WalletConnectService => WalletConnectService.getInstance();

/** Approve a session with `topic`: the SDK store and our bookkeeping hold it. */
const seed = async (topic: string): Promise<void> => {
  mockApprove.mockResolvedValueOnce({ topic });
  await service().approveSession(proposal, [account]);
  mockSessionKeys.push(topic);
};

const activeTopics = (): string[] =>
  service()
    .getActiveSessions()
    .map((s) => s.topic);

describe('WalletConnectService.disconnectSession (v2)', () => {
  let emit: jest.SpyInstance;
  let spies: jest.SpyInstance[] = [];

  beforeEach(() => {
    jest.clearAllMocks();
    mockSessionKeys.length = 0;
    mockProvider.session = undefined;
    jest.mocked(Keys.getSigningInfo).mockResolvedValue({
      canSign: true,
      signingAddress: 'AAAA',
      isRekeyed: false,
      scheme: 'ed25519' as const,
    });
    spies = [jest.spyOn(console, 'log').mockImplementation(() => {})];
  });

  afterEach(() => {
    spies.forEach((spy) => spy.mockRestore());
  });

  const spyEmit = () => {
    emit = jest.spyOn(service(), 'emit');
    spies.push(emit);
  };

  it('disconnects the requested session, not the provider startup session', async () => {
    await seed('topic-a1');
    await seed('topic-b1');
    mockProvider.session = { topic: 'topic-a1' };
    spyEmit();

    await service().disconnectSession('topic-b1');

    expect(mockSignClientDisconnect).toHaveBeenCalledTimes(1);
    expect(mockSignClientDisconnect).toHaveBeenCalledWith({
      topic: 'topic-b1',
      reason: USER_DISCONNECTED,
    });
    expect(mockProvider.disconnect).not.toHaveBeenCalled();
    expect(activeTopics()).not.toContain('topic-b1');
    expect(activeTopics()).toContain('topic-a1');
    expect(emit).toHaveBeenCalledWith('session_disconnected', 'topic-b1');
    expect(emit).toHaveBeenCalledWith('sessions_changed');
  });

  it('disconnects a session approved after launch (no provider session)', async () => {
    await seed('topic-t2');
    spyEmit();

    await expect(
      service().disconnectSession('topic-t2')
    ).resolves.toBeUndefined();

    expect(mockSignClientDisconnect).toHaveBeenCalledTimes(1);
    expect(mockSignClientDisconnect).toHaveBeenCalledWith({
      topic: 'topic-t2',
      reason: USER_DISCONNECTED,
    });
    expect(mockProvider.disconnect).not.toHaveBeenCalled();
    expect(activeTopics()).not.toContain('topic-t2');
    expect(emit).toHaveBeenCalledWith('session_disconnected', 'topic-t2');
    expect(emit).toHaveBeenCalledWith('sessions_changed');
  });

  it('drops a session the SDK no longer holds without an SDK call', async () => {
    await seed('topic-a3');
    await seed('topic-gone3');
    mockSessionKeys.splice(mockSessionKeys.indexOf('topic-gone3'), 1);
    mockProvider.session = { topic: 'topic-a3' };
    spyEmit();

    await expect(
      service().disconnectSession('topic-gone3')
    ).resolves.toBeUndefined();

    expect(mockSignClientDisconnect).not.toHaveBeenCalled();
    expect(mockProvider.disconnect).not.toHaveBeenCalled();
    expect(activeTopics()).not.toContain('topic-gone3');
    expect(activeTopics()).toContain('topic-a3');
    expect(emit).toHaveBeenCalledWith('session_disconnected', 'topic-gone3');
    expect(emit).toHaveBeenCalledWith('sessions_changed');
  });

  it('keeps the session and emits nothing when the SDK disconnect fails', async () => {
    await seed('topic-t4');
    mockProvider.session = { topic: 'topic-t4' };
    mockSignClientDisconnect.mockRejectedValueOnce(new Error('offline'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    spies.push(log);
    spyEmit();

    await expect(service().disconnectSession('topic-t4')).rejects.toThrow(
      /^Session disconnect failed:/
    );

    expect(log).toHaveBeenCalledWith(
      'Failed to disconnect session:',
      'offline'
    );
    expect(activeTopics()).toContain('topic-t4');
    expect(emit).not.toHaveBeenCalledWith('session_disconnected', 'topic-t4');
    expect(emit).not.toHaveBeenCalledWith('sessions_changed');
  });

  // Last: the wipe moves the epoch for every later case in this file.
  it('reports nothing for a session when a wipe runs during the SDK disconnect', async () => {
    await seed('topic-t5');
    mockSignClientDisconnect.mockImplementationOnce(async () => {
      runWipeResets();
    });
    spies.push(jest.spyOn(console, 'error').mockImplementation(() => {}));
    spyEmit();

    await expect(
      service().disconnectSession('topic-t5')
    ).rejects.toBeInstanceOf(WalletConnectRestartRequiredError);

    expect(mockSignClientDisconnect).toHaveBeenCalledTimes(1);
    expect(emit).not.toHaveBeenCalledWith('session_disconnected', 'topic-t5');
  });
});
