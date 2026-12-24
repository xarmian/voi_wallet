/**
 * The life of a sent message, on screen and in storage. The sender can't read
 * its own message back from the chain, so what is saved must never be behind
 * what was submitted, and a message that may have landed is never offered for
 * sending again.
 *
 * The store, the saved rows, the messaging service, the send and the signature
 * are real. The network, the stored keys and the chat key check are faked.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
const mockSubmit = jest.fn();
const mockIndexer = jest.fn();
jest.mock('@/services/network', () => {
  const sdk = jest.requireActual<typeof import('algosdk')>('algosdk');
  const config = jest.requireActual<typeof import('@/services/network/config')>(
    '@/services/network/config'
  );
  const { genesisHash, genesisId } = config.getNetworkConfig('voi-mainnet');
  const get = async (path: string, query: Record<string, string>) => ({
    body: new TextEncoder().encode(
      JSON.stringify(await mockIndexer(path, query))
    ),
    status: 200,
    headers: {},
  });
  const unused = async () => {
    throw new Error('Not a read');
  };
  const indexer = new sdk.Indexer({ get, post: unused, delete: unused });
  const service = {
    getSuggestedParams: async () => ({
      flatFee: false,
      fee: 0n,
      minFee: 1000n,
      firstValid: 1n,
      lastValid: 1001n,
      genesisID: genesisId,
      genesisHash: new Uint8Array(Buffer.from(genesisHash, 'base64')),
    }),
    getAccountRekeyInfo: async () => ({ isRekeyed: false }),
    getCurrentNetworkId: () => 'voi-mainnet',
    submitTransaction: (blob: Uint8Array) => mockSubmit(blob),
    getIndexerClient: () => indexer,
  };
  return {
    NetworkService: { getInstance: () => service },
    networkService: service,
  };
});
const mockReadKey = jest.fn();
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getPrivateKey: (id: string) => mockReadKey(id),
    probeSecretPresenceStrict: async () => false,
  },
}));
let mockAccounts: { id: string; address: string; type: string }[] = [];
let mockActive = '';
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: async () => ({ accounts: mockAccounts }),
  },
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({
      loadAccountBalance: async () => {},
      wallet: {
        activeAccountId: mockAccounts.find((a) => a.address === mockActive)?.id,
        accounts: mockAccounts,
      },
    }),
  },
}));
const mockReadState = jest.fn();
jest.mock('@/services/messaging/chatKeyRecords', () => ({
  readChatKeyState: (address: string) => mockReadState(address),
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    getConnectedDevice: () => null,
    getDevices: () => [],
  },
}));
const mockRecord = jest.fn();
jest.mock('@/services/security/transactionTracker', () => ({
  TransactionTracker: { recordTransaction: () => mockRecord() },
}));
jest.mock('@/services/supabase', () => ({ getSupabaseClient: () => null }));

import AsyncStorage from '@react-native-async-storage/async-storage';
import algosdk from 'algosdk';
import nacl from 'tweetnacl';
import { decodeBase64 } from 'tweetnacl-util';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { secureStorage } from '@/platform';
import messagingService from '@/services/messaging';
import { mockThreadStorage } from '@/services/messaging/__tests__/mockThreadStorage';
import { forgetThreadCache } from '@/services/messaging/threadCache';
import type { Message } from '@/services/messaging/types';
import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import { AppLockSignal } from '@/services/secure/appLockState';
import { WRITE_TIMEOUT_MS } from '@/services/secure/boundedWrites';
import { runWipeResets } from '@/services/wipe/gate';
import { useMessagesStore } from '@/store/messagesStore';
import {
  NetworkId,
  TransactionExpiredError,
  TransactionMaybeSubmittedError,
  TransactionRejectedError,
} from '@/types/network';

const ME = makeAccount('sends:me');
const OTHER = makeAccount('sends:other');
const FRIEND = makeAccount('sends:friend').addr;
const FRIEND_KEY = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(1));
const LAST_VALID = 1001;

const items = mockThreadStorage();
const store = useMessagesStore.getState;
const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};
// What a failed test still holds would stop every later one.
const held: (() => void)[] = [];
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  held.push(() => resolve(undefined as T));
  return { promise, resolve };
}

type Copy = [kind: 'local' | 'tx', status: string, content: string];
const copies = (messages: Message[] = []): Copy[] =>
  messages.map(({ id, status, content }) => [
    id.startsWith('pending-') ? 'local' : 'tx',
    status,
    content,
  ]);
const inStore = () => store().threads[FRIEND]?.messages ?? [];
const onScreen = () => copies(inStore());

const rowsOf = (address: string) => `@messages/rows/${address}/`;
const isRowOf = (address: string, name: string) =>
  name.startsWith(rowsOf(address)) &&
  /^\d+$/.test(name.slice(rowsOf(address).length));
const disk = () =>
  (AsyncStorage as unknown as Record<string, Record<string, string>>)
    .__INTERNAL_MOCK_STORAGE__;
/** What the rows hold, read without the app. */
function saved(address = ME.addr): Message[] {
  const names = Object.keys(disk()).filter((name) => isRowOf(address, name));
  if (!names.length) return [];
  const key = decodeBase64(items.get(`voi_messages_key_${address}`)!);
  return names.sort().flatMap((name) => {
    const bytes = decodeBase64(disk()[name].slice('vmc1:'.length));
    const plain = nacl.secretbox.open(bytes.slice(24), bytes.slice(0, 24), key);
    return JSON.parse(new TextDecoder().decode(plain!));
  });
}
const inStorage = (address?: string) => copies(saved(address));

/** The app is killed and opened: only storage is left. */
async function reload(address = ME.addr) {
  runWipeResets();
  await flush();
  await switchTo(address);
}
async function switchTo(address: string) {
  mockActive = address;
  await store().loadCachedThreads(address);
}
const afterReload = async (address?: string) => {
  await reload(address);
  return onScreen();
};

type Call = (...args: unknown[]) => Promise<unknown>;
let restores: (() => void)[] = [];
/** Runs `instead` for calls of `method`, which can go on to the real one. */
function intercept(
  method: 'getItem' | 'setItem' | 'removeItem',
  instead: (go: () => Promise<unknown>, name: string) => Promise<unknown>
) {
  const mock = AsyncStorage[method] as unknown as jest.Mock;
  const real = mock.getMockImplementation() as Call;
  mock.mockImplementation((...args: unknown[]) =>
    instead(() => real(...args), args[0] as string)
  );
  const restore = () => mock.mockImplementation(real);
  restores.push(restore);
  return restore;
}
/**
 * Runs `instead` for the save that comes before the submit: the first write of
 * a row of the sender after the message was signed.
 */
function atTheSave(instead: (go: () => Promise<unknown>) => Promise<unknown>) {
  const reached = deferred();
  let isDone = false;
  intercept('setItem', (go, name) => {
    if (isDone || !isRowOf(ME.addr, name) || !isSigned) return go();
    isDone = true;
    reached.resolve();
    return instead(go);
  });
  return reached.promise;
}

/** One send, with the result of its promise as text. */
function send(content = 'hello', retryId?: string) {
  const outcome = store()
    .sendMessage(
      {
        senderAddress: ME.addr,
        recipientAddress: FRIEND,
        content,
        maxFee: 1000n,
      },
      retryId
    )
    .then(
      () => 'resolved',
      (error: Error) => error.message
    );
  return { outcome };
}

let isSigned = false;
let network: string;
const txIdOf = (blob: Uint8Array) =>
  algosdk.decodeSignedTransaction(blob).txn.txID();
const confirmed = async (blob: Uint8Array) => ({
  txId: txIdOf(blob),
  confirmed: true,
});
const refused = async () => {
  throw new TransactionRejectedError('', 'overspend');
};
const unclear = async () => {
  throw new Error('Transaction failed: timeout');
};

const OUTCOMES = [
  ['confirmed', confirmed, 'resolved', ['tx', 'confirmed']],
  ['refused', refused, expect.stringMatching(/rejected/), ['local', 'failed']],
  ['unclear', unclear, 'resolved', ['tx', 'pending']],
] as const;

beforeEach(async () => {
  AppLockSignal.setUnlocked(true);
  isSigned = false;
  network = NetworkId.VOI_MAINNET;
  setActiveNetworkResolver(() => network);
  for (const level of ['log', 'warn', 'error'] as const)
    jest.spyOn(console, level).mockImplementation(() => {});
  mockAccounts = [ME, OTHER].map(({ addr }) => ({
    id: addr,
    address: addr,
    type: 'standard',
  }));
  mockReadKey.mockReset().mockImplementation(async (id: string) => {
    isSigned = true;
    return (id === ME.addr ? ME : OTHER).sk.slice();
  });
  mockReadState.mockReset().mockResolvedValue({
    kind: 'v1-only',
    publicKey: FRIEND_KEY.publicKey,
  });
  mockRecord.mockReset().mockResolvedValue(undefined);
  mockSubmit.mockReset().mockImplementation(confirmed);
  mockIndexer.mockReset().mockRejectedValue(new Error('offline'));
  jest.spyOn(messagingService, 'getKeyRing').mockResolvedValue({
    current: { pk: 'K' },
    previous: [],
    registered: new Set(),
    complete: true,
    revoked: false,
  } as never);
  jest.spyOn(messagingService, 'fetchMessages').mockResolvedValue({
    messages: [],
    failed: [],
    confirmedIds: [],
    fetched: 0,
    oldestRound: null,
  });
  runWipeResets();
  await AsyncStorage.clear();
  await switchTo(ME.addr);
});
afterEach(async () => {
  held.splice(0).forEach((release) => release());
  await flush();
  restores.reverse().forEach((restore) => restore());
  restores = [];
});

/** A message that the node refused, so it offers Retry. */
async function failedMessage(content = 'hello'): Promise<string> {
  mockSubmit.mockImplementationOnce(refused);
  await send(content).outcome;
  isSigned = false;
  mockSubmit.mockClear();
  return inStore().find((m) => m.content === content)!.id;
}

describe.each([
  ['a new message', async (): Promise<string | undefined> => undefined],
  ['a retry', () => failedMessage()],
])('%s', (_, prepare) => {
  let retryId: string | undefined;
  beforeEach(async () => {
    retryId = await prepare();
  });

  it('before it is signed: pending on screen, failed in storage', async () => {
    const reading = deferred();
    mockReadState.mockImplementation(async () => {
      await reading.promise;
      throw new Error('killed');
    });
    const { outcome } = send('hello', retryId);
    await flush();
    expect(onScreen()).toEqual([['local', 'pending', 'hello']]);
    expect(inStore()[0].fee).toBe(1000);
    expect(inStorage()).toEqual([['local', 'failed', 'hello']]);
    expect(await afterReload()).toEqual([['local', 'failed', 'hello']]);
    reading.resolve();
    await outcome;
    expect(onScreen()).toEqual([['local', 'failed', 'hello']]);
  });

  it('fails before it is signed: failed', async () => {
    mockReadState.mockRejectedValue(new Error('no keys'));
    expect(await send('hello', retryId).outcome).toBe('no keys');
    expect(onScreen()).toEqual([['local', 'failed', 'hello']]);
    expect(inStorage()).toEqual([['local', 'failed', 'hello']]);
    expect(await afterReload()).toEqual([['local', 'failed', 'hello']]);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('is refused by the signer: failed', async () => {
    mockReadKey.mockRejectedValue(new Error('no key'));
    expect(await send('hello', retryId).outcome).toMatch(/no key/);
    expect(onScreen()).toEqual([['local', 'failed', 'hello']]);
    expect(await afterReload()).toEqual([['local', 'failed', 'hello']]);
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('waits for its save before it is submitted, then is saved under its ID', async () => {
    const saving = deferred();
    const reached = atTheSave(async (go) => {
      await saving.promise;
      return go();
    });
    const answer = deferred();
    mockSubmit.mockImplementation(async (blob) => {
      await answer.promise;
      return confirmed(blob);
    });
    const { outcome } = send('hello', retryId);
    await reached;
    await flush();
    expect(onScreen()).toEqual([['tx', 'pending', 'hello']]);
    expect(inStorage()).toEqual([['local', 'failed', 'hello']]);
    expect(mockSubmit).not.toHaveBeenCalled();

    saving.resolve();
    await flush();
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    const [held] = saved();
    expect(held).toMatchObject({
      id: txIdOf(mockSubmit.mock.calls[0][0]),
      status: 'pending',
      content: 'hello',
      lastValid: LAST_VALID,
      localId: expect.stringMatching(/^pending-/),
    });
    if (retryId) expect(held.localId).toBe(retryId);
    expect(onScreen()).toEqual([['tx', 'pending', 'hello']]);
    // Killed between the submit and its answer.
    expect(await afterReload()).toEqual([['tx', 'pending', 'hello']]);
    answer.resolve();
    await outcome;
  });

  it('is not submitted when that save fails: failed', async () => {
    atTheSave(() => Promise.reject(new Error('full')));
    expect(await send('hello', retryId).outcome).toMatch(
      /could not be saved on this phone.*not sent/
    );
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(onScreen()).toEqual([['local', 'failed', 'hello']]);
    expect(inStorage()).toEqual([['local', 'failed', 'hello']]);
    expect(await afterReload()).toEqual([['local', 'failed', 'hello']]);
  });

  it('is not submitted when the network changed after that save: failed', async () => {
    atTheSave(async (go) => {
      await go();
      network = NetworkId.ALGORAND_MAINNET;
    });
    expect(await send('hello', retryId).outcome).toMatch(/network/i);
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(onScreen()).toEqual([['local', 'failed', 'hello']]);
    expect(inStore()[0]).not.toHaveProperty('lastValid');
    expect(inStorage()).toEqual([['local', 'failed', 'hello']]);
    expect(await afterReload()).toEqual([['local', 'failed', 'hello']]);
  });

  it('is confirmed', async () => {
    expect(await send('hello', retryId).outcome).toBe('resolved');
    expect(onScreen()).toEqual([['tx', 'confirmed', 'hello']]);
    expect(inStorage()).toEqual([['tx', 'confirmed', 'hello']]);
    expect(saved()[0].lastValid).toBeUndefined();
    expect(await afterReload()).toEqual([['tx', 'confirmed', 'hello']]);
  });

  it.each([
    ['is refused by the node', refused],
    [
      'expired',
      async () => {
        throw new TransactionExpiredError('', 1001n);
      },
    ],
  ])('%s: failed', async (_name, answer) => {
    mockSubmit.mockImplementation(answer);
    expect(await send('hello', retryId).outcome).toMatch(/^Transaction failed/);
    expect(onScreen()).toEqual([['local', 'failed', 'hello']]);
    const [held] = saved();
    expect(held.id).toBe(inStore()[0].id);
    expect(held).not.toHaveProperty('lastValid');
    expect(held).not.toHaveProperty('localId');
    if (retryId) expect(held.id).toBe(retryId);
    expect(await afterReload()).toEqual([['local', 'failed', 'hello']]);
  });

  it.each<[string, (blob: Uint8Array) => Promise<unknown>]>([
    ['an error of unknown meaning', unclear],
    [
      'an answer that it may have been submitted',
      async () => {
        throw new TransactionMaybeSubmittedError();
      },
    ],
    [
      'an error that reads as a cancel',
      async () => {
        throw new Error('User rejected');
      },
    ],
    [
      'no confirmation in time',
      async (blob) => ({ txId: txIdOf(blob), confirmed: false }),
    ],
    ['another ID', async () => ({ txId: 'ANOTHER', confirmed: true })],
    [
      'an error in the work after the node took it',
      async (blob) => {
        mockRecord.mockRejectedValue(new Error('storage'));
        return confirmed(blob);
      },
    ],
  ])('stays pending under its ID after %s', async (_name, answer) => {
    mockSubmit.mockImplementation(answer);
    expect(await send('hello', retryId).outcome).toBe('resolved');
    const id = txIdOf(mockSubmit.mock.calls[0][0]);
    expect(inStore()).toMatchObject([{ id, status: 'pending' }]);
    expect(saved()).toMatchObject([
      { id, status: 'pending', lastValid: LAST_VALID },
    ]);
    expect(await afterReload()).toEqual([['tx', 'pending', 'hello']]);
  });
});

describe.each(OUTCOMES)(
  'the account is switched, and the send is %s',
  (_, answer, result, state) => {
    const expected = [[...state, 'hello']];

    it.each(['before signing', 'during the save', 'after the submit'])(
      'switched %s',
      async (moment) => {
        const [gate, reached] = [deferred(), deferred()];
        const hold = async () => {
          reached.resolve();
          await gate.promise;
        };
        if (moment === 'before signing')
          mockReadState.mockImplementation(async () => {
            await hold();
            return { kind: 'v1-only', publicKey: FRIEND_KEY.publicKey };
          });
        if (moment === 'during the save')
          void atTheSave(async (go) => {
            await hold();
            return go();
          });
        mockSubmit.mockImplementation(async (blob) => {
          if (moment === 'after the submit') await hold();
          return answer(blob);
        });
        const { outcome } = send();
        await reached.promise;
        await flush();
        await switchTo(OTHER.addr);
        gate.resolve();
        expect(await outcome).toEqual(result);

        expect(store().currentUserAddress).toBe(OTHER.addr);
        expect(store().threads).toEqual({});
        expect(inStorage(OTHER.addr)).toEqual([]);
        expect(inStorage()).toEqual(expected);
        await switchTo(ME.addr);
        expect(onScreen()).toEqual(expected);
        expect(await afterReload()).toEqual(expected);
      }
    );

    it('switched back before it ends', async () => {
      const [gate, reached] = [deferred(), deferred()];
      mockSubmit.mockImplementation(async (blob) => {
        reached.resolve();
        await gate.promise;
        return answer(blob);
      });
      const { outcome } = send();
      await reached.promise;
      await switchTo(OTHER.addr);
      await switchTo(ME.addr);
      expect(onScreen()).toEqual([['tx', 'pending', 'hello']]);
      gate.resolve();
      expect(await outcome).toEqual(result);
      expect(onScreen()).toEqual(expected);
      expect(await afterReload()).toEqual(expected);
    });
  }
);

describe('a load that began before the save', () => {
  const OLD = `@messages/${ME.addr}`;
  const earlier: Message = {
    id: 'EARLIER',
    threadId: FRIEND,
    direction: 'sent',
    content: 'earlier',
    timestamp: 1,
    status: 'confirmed',
  };

  it.each([
    ['a normal load', false],
    ['the move from the old row', true],
  ])('%s does not undo the save', async (_, isMove) => {
    const [reading, answer] = [deferred(), deferred()];
    mockReadState.mockImplementation(async () => {
      await reading.promise;
      return { kind: 'v1-only', publicKey: FRIEND_KEY.publicKey };
    });
    mockSubmit.mockImplementation(async (blob) => {
      await answer.promise;
      return unclear();
    });
    const { outcome } = send();
    await flush();
    await switchTo(OTHER.addr);
    if (isMove)
      await AsyncStorage.setItem(
        OLD,
        JSON.stringify({
          [FRIEND]: {
            friendAddress: FRIEND,
            messages: [earlier],
            lastMessageTimestamp: 1,
            unreadCount: 0,
          },
        })
      );

    // The rows are read, and the load waits for the read after them.
    const [others, reached] = [deferred(), deferred()];
    intercept('getItem', async (go, name) => {
      if (name === `@messages/hidden/${ME.addr}`) {
        reached.resolve();
        await others.promise;
      }
      return go();
    });
    const loading = switchTo(ME.addr);
    await reached.promise;
    reading.resolve();
    await flush();
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(inStorage()).toEqual([['tx', 'pending', 'hello']]);

    // From here storage never goes without it.
    const without: string[] = [];
    for (const method of ['setItem', 'removeItem'] as const)
      intercept(method, async (go, name) => {
        await go();
        const states = saved().filter((m) => m.content === 'hello');
        if (!states.some(({ status }) => status === 'pending'))
          without.push(name);
      });
    others.resolve();
    await loading;
    const expected = [
      ...(isMove ? [['tx', 'confirmed', 'earlier']] : []),
      ['tx', 'pending', 'hello'],
    ];
    expect(onScreen()).toEqual(expected);
    expect(without).toEqual([]);
    expect(inStorage()).toHaveLength(expected.length);
    if (isMove) expect(disk()).not.toHaveProperty([OLD]);
    answer.resolve();
    await outcome;
    expect(onScreen()).toEqual(expected);
    expect(await afterReload()).toEqual(expected);
  });

  it('a send that ends during the load shows how it ended', async () => {
    const answer = deferred();
    mockSubmit.mockImplementation(async (blob) => {
      await answer.promise;
      return confirmed(blob);
    });
    const { outcome } = send();
    await flush();
    await switchTo(OTHER.addr);
    const [others, reached] = [deferred(), deferred()];
    intercept('getItem', async (go, name) => {
      if (name === `@messages/hidden/${ME.addr}`) {
        reached.resolve();
        await others.promise;
      }
      return go();
    });
    const loading = switchTo(ME.addr);
    await reached.promise;
    answer.resolve();
    await outcome;
    others.resolve();
    await loading;
    expect(onScreen()).toEqual([['tx', 'confirmed', 'hello']]);
    expect(await afterReload()).toEqual([['tx', 'confirmed', 'hello']]);
  });
});

describe('while the move from the old row is not finished', () => {
  const OLD = `@messages/${ME.addr}`;
  let unblock: () => void;
  beforeEach(async () => {
    const failed: Message = {
      id: 'pending-1',
      threadId: FRIEND,
      direction: 'sent',
      content: 'again',
      timestamp: 1,
      status: 'failed',
      fee: 1000,
    };
    await AsyncStorage.setItem(
      OLD,
      JSON.stringify({
        [FRIEND]: {
          friendAddress: FRIEND,
          messages: [failed],
          lastMessageTimestamp: 1,
          unreadCount: 0,
        },
      })
    );
    unblock = intercept('removeItem', (go, name) =>
      name === OLD ? Promise.reject(new Error('busy')) : go()
    );
    await reload();
    expect(disk()).toHaveProperty([OLD]);
  });

  it('a message is sent, and is in storage', async () => {
    expect(await send().outcome).toBe('resolved');
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(disk()).toHaveProperty([OLD]);
    const expected = [
      ['local', 'failed', 'again'],
      ['tx', 'confirmed', 'hello'],
    ];
    expect(inStorage()).toEqual(expected);
    expect(await afterReload()).toEqual(expected);
  });

  it.each(OUTCOMES.filter(([name]) => name !== 'refused'))(
    'a message of the old row that is retried and %s shows once, and the move can finish',
    async (_, answer, _result, state) => {
      mockSubmit.mockImplementation(answer);
      expect(await send('again', 'pending-1').outcome).toBe('resolved');
      expect(inStorage()).toEqual([[...state, 'again']]);
      expect(await afterReload()).toEqual([[...state, 'again']]);
      expect(disk()).toHaveProperty([OLD]);
      unblock();
      expect(await afterReload()).toEqual([[...state, 'again']]);
      expect(disk()).not.toHaveProperty([OLD]);
      expect(inStorage()).toEqual([[...state, 'again']]);
    }
  );
});

describe('the save before the submit takes too long', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
  });
  afterEach(() => {
    jest.useRealTimers();
  });
  const past = () =>
    mockIndexer.mockResolvedValue({
      'current-round': LAST_VALID + 1,
      transactions: [],
    });

  it('it is not submitted, and is failed also when the save lands later', async () => {
    const saving = deferred();
    const reached = atTheSave(async (go) => {
      await saving.promise;
      return go();
    });
    const { outcome } = send();
    await reached;
    await flush();
    await jest.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
    await flush();
    expect(onScreen()).toEqual([['local', 'failed', 'hello']]);
    saving.resolve();
    expect(await outcome).toMatch(/could not be saved/);
    await flush();
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(inStorage()).toEqual([['local', 'failed', 'hello']]);
  });

  it('killed once that save landed, it is failed when its last round has passed', async () => {
    const saving = deferred();
    const landed = deferred();
    const reached = atTheSave(async (go) => {
      await saving.promise;
      await go();
      runWipeResets();
      landed.resolve();
    });
    const { outcome } = send();
    await reached;
    await flush();
    await jest.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
    saving.resolve();
    await landed.promise;
    await outcome;
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(await afterReload()).toEqual([['tx', 'pending', 'hello']]);
    past();
    await store().fetchThreadMessages(ME.addr, FRIEND);
    expect(onScreen()).toEqual([['local', 'failed', 'hello']]);
    expect(await afterReload()).toEqual([['local', 'failed', 'hello']]);
  });
});

describe('the chat key can not be read', () => {
  let isLocked: boolean;
  beforeEach(async () => {
    await send('earlier').outcome;
    mockSubmit.mockClear();
    isLocked = true;
    const get = jest.mocked(secureStorage.getItem);
    const real = get.getMockImplementation()!;
    get.mockImplementation(async (key) => {
      if (isLocked && key.startsWith('voi_messages_key_'))
        throw new Error('locked');
      return real(key);
    });
  });

  it.each([
    ['during a send', async () => {}],
    ['since the history was loaded', async () => void (await reload())],
  ])('%s: nothing is sent, and the next Retry sends', async (_, prepare) => {
    await prepare();
    expect(await send().outcome).toMatch(/could not be saved/);
    expect(mockSubmit).not.toHaveBeenCalled();
    const failed = inStore().find(({ content }) => content === 'hello')!;
    expect(failed.status).toBe('failed');

    // It is still there after another account was shown.
    await switchTo(OTHER.addr);
    await switchTo(ME.addr);
    expect(inStore().find(({ id }) => id === failed.id)?.status).toBe('failed');

    isLocked = false;
    expect(await send('hello', failed.id).outcome).toBe('resolved');
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    const expected = [
      ['tx', 'confirmed', 'earlier'],
      ['tx', 'confirmed', 'hello'],
    ];
    expect(onScreen()).toEqual(expected);
    expect(await afterReload()).toEqual(expected);
  });
});

it('keeps a message that can not be saved while other accounts are shown', async () => {
  intercept('setItem', (go, name) =>
    isRowOf(ME.addr, name) ? Promise.reject(new Error('full')) : go()
  );
  expect(await send().outcome).toMatch(/could not be saved/);
  for (let i = 0; i < 3; i++) {
    await switchTo(OTHER.addr);
    await switchTo(ME.addr);
    expect(onScreen()).toEqual([['local', 'failed', 'hello']]);
  }
  expect(mockSubmit).not.toHaveBeenCalled();
});

describe('the account goes while its message is saved', () => {
  it.each(['removed', 'removed while another one is shown', 'wiped'])(
    '%s: nothing is submitted, and nothing is left',
    async (how) => {
      const saving = deferred();
      const reached = atTheSave(async (go) => {
        await saving.promise;
        return go();
      });
      const { outcome } = send();
      await reached;
      if (how.includes('another')) await switchTo(OTHER.addr);
      let gone: Promise<unknown>;
      if (how === 'wiped') {
        const { pending } = runWipeResets();
        gone = Promise.all(pending.map(({ done }) => done)).then(() =>
          AsyncStorage.clear()
        );
      } else {
        mockAccounts = mockAccounts.filter(
          ({ address }) => address !== ME.addr
        );
        gone = forgetThreadCache(ME.addr);
      }
      saving.resolve();
      await gone;
      expect(await outcome).toMatch(/could not be saved/);
      await flush();
      expect(mockSubmit).not.toHaveBeenCalled();
      expect(
        Object.keys(disk()).filter((name) => name.includes(ME.addr))
      ).toEqual([]);
      expect(store().threads).toEqual({});
    }
  );

  it.each(OUTCOMES)(
    'removed after the submit, which is %s: nothing is written',
    async (_, answer) => {
      const [gate, reached] = [deferred(), deferred()];
      mockSubmit.mockImplementation(async (blob) => {
        reached.resolve();
        await gate.promise;
        return answer(blob);
      });
      const { outcome } = send();
      await reached.promise;
      await forgetThreadCache(ME.addr);
      gate.resolve();
      await outcome;
      await flush();
      expect(
        Object.keys(disk()).filter((name) => name.includes(ME.addr))
      ).toEqual([]);
      expect(store().threads).toEqual({});
    }
  );
});

describe('while a message is sent', () => {
  it('two taps on Retry make one send', async () => {
    const id = await failedMessage();
    const taps = [send('hello', id), send('hello', id)];
    for (const { outcome } of taps) expect(await outcome).toBe('resolved');
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(onScreen()).toEqual([['tx', 'confirmed', 'hello']]);
    // Nor does one for a message that isn't failed any more.
    await send('hello', id).outcome;
    await send('hello', inStore()[0].id).outcome;
    expect(mockSubmit).toHaveBeenCalledTimes(1);
  });

  it('another save does not change what is stored for it', async () => {
    const gate = deferred();
    mockReadState.mockImplementation(async () => {
      await gate.promise;
      return { kind: 'v1-only', publicKey: FRIEND_KEY.publicKey };
    });
    const { outcome } = send();
    await flush();
    store().addMessage({
      id: 'R1',
      threadId: FRIEND,
      direction: 'received',
      content: 'hi',
      timestamp: 1,
      status: 'confirmed',
    });
    await flush();
    expect(inStorage()).toEqual([
      ['local', 'failed', 'hello'],
      ['tx', 'confirmed', 'hi'],
    ]);
    gate.resolve();
    await outcome;
    expect(onScreen()).toEqual([
      ['tx', 'confirmed', 'hi'],
      ['tx', 'confirmed', 'hello'],
    ]);
  });

  describe('a whole save of what the store held before', () => {
    beforeEach(() => {
      jest.spyOn(messagingService, 'isKeyRegistered').mockResolvedValue(true);
      jest.spyOn(messagingService, 'fetchAllConversations').mockResolvedValue({
        conversations: new Map(),
        failed: [],
        confirmedIds: [],
        stop: 'complete',
        maxId: null,
      });
    });
    // It changes nothing in the store, and saves all of that.
    const poll = () => store().fetchAllThreads(ME.addr);

    // The one save changes storage behind the back of the whole saves, so the
    // next of those has to look again.
    it('is not skipped after a send', async () => {
      const id = await failedMessage();
      await poll();
      const { threads } = store();
      mockSubmit.mockImplementation(unclear);
      await send('hello', id).outcome;
      expect(inStorage()).toEqual([['tx', 'pending', 'hello']]);
      useMessagesStore.setState({ threads });
      await poll();
      expect(inStorage()).toEqual([['local', 'failed', 'hello']]);
    });

    it('is not skipped when one was still running as a message was settled', async () => {
      mockSubmit.mockImplementation(unclear);
      await send().outcome;
      const answer = deferred<unknown>();
      mockIndexer.mockReturnValue(answer.promise);
      const loading = store().fetchThreadMessages(ME.addr, FRIEND);
      await flush();
      const gate = deferred();
      intercept('setItem', async (go) => {
        await gate.promise;
        return go();
      });
      store().addMessage({
        id: 'R1',
        threadId: FRIEND,
        direction: 'received',
        content: 'hi',
        timestamp: 1,
        status: 'confirmed',
      });
      await flush();
      const { threads } = store();
      answer.resolve({ 'current-round': LAST_VALID + 1, transactions: [] });
      await flush();
      gate.resolve();
      await loading;
      expect(inStorage()).toContainEqual(['local', 'failed', 'hello']);
      useMessagesStore.setState({ threads });
      await poll();
      expect(inStorage()).toContainEqual(['tx', 'pending', 'hello']);
    });
  });

  it.each([
    ['no answer', unclear],
    ['a refusal', refused],
  ])('a chat load that finds it on chain wins over %s', async (_, answer) => {
    const [gate, reached] = [deferred(), deferred()];
    mockSubmit.mockImplementation(async () => {
      reached.resolve();
      await gate.promise;
      return answer();
    });
    const { outcome } = send();
    await reached.promise;
    jest.mocked(messagingService.fetchMessages).mockResolvedValueOnce({
      messages: [],
      failed: [],
      confirmedIds: [inStore()[0].id],
      fetched: 1,
      oldestRound: 5,
    });
    await store().fetchThreadMessages(ME.addr, FRIEND);
    expect(onScreen()).toEqual([['tx', 'confirmed', 'hello']]);
    gate.resolve();
    expect(await outcome).toBe('resolved');
    expect(onScreen()).toEqual([['tx', 'confirmed', 'hello']]);
    expect(await afterReload()).toEqual([['tx', 'confirmed', 'hello']]);
  });

  it('two messages with the same text stay two', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    mockReadState.mockRejectedValue(new Error('no keys'));
    await send().outcome;
    await send().outcome;
    const two = [
      ['local', 'failed', 'hello'],
      ['local', 'failed', 'hello'],
    ];
    expect(onScreen()).toEqual(two);
    expect(await afterReload()).toEqual(two);
  });

  it('refuses while the store can not hold the sender', async () => {
    await switchTo(OTHER.addr);
    expect(await send().outcome).toBe(
      'Messages are still loading for this account. Try again.'
    );
    expect(mockReadState).not.toHaveBeenCalled();
    expect(store().threads).toEqual({});
  });

  it('loads the sender first when the store has nothing yet', async () => {
    await send('earlier').outcome;
    runWipeResets();
    await flush();
    expect(await send().outcome).toBe('resolved');
    expect(onScreen()).toEqual([
      ['tx', 'confirmed', 'earlier'],
      ['tx', 'confirmed', 'hello'],
    ]);
  });
});

describe('a pending message when its chat is loaded', () => {
  let id: string;
  beforeEach(async () => {
    mockSubmit.mockImplementation(unclear);
    await send().outcome;
    [{ id }] = inStore();
  });
  const load = () => store().fetchThreadMessages(ME.addr, FRIEND);

  it('on chain: confirmed, with its round', async () => {
    mockIndexer.mockResolvedValue({
      'current-round': 50,
      transactions: [{ id, 'confirmed-round': 42 }],
    });
    await load();
    expect(mockIndexer).toHaveBeenCalledTimes(1);
    expect(mockIndexer.mock.calls[0][1]).toEqual({ txid: id });
    expect(inStore()).toMatchObject([
      { id, status: 'confirmed', confirmedRound: 42 },
    ]);
    expect(await afterReload()).toEqual([['tx', 'confirmed', 'hello']]);
    await load();
    expect(mockIndexer).toHaveBeenCalledTimes(1);
  });

  it('can no longer land: failed under its first ID, and Retry sends it', async () => {
    const [{ localId }] = saved();
    mockIndexer.mockResolvedValue({
      'current-round': LAST_VALID + 1,
      transactions: [],
    });
    await load();
    expect(inStore()).toMatchObject([{ id: localId, status: 'failed' }]);
    expect(inStore()[0].lastValid).toBeUndefined();
    expect(inStore()[0].localId).toBeUndefined();
    expect(await afterReload()).toEqual([['local', 'failed', 'hello']]);
    mockSubmit.mockImplementation(confirmed);
    expect(await send('hello', localId).outcome).toBe('resolved');
    expect(onScreen()).toEqual([['tx', 'confirmed', 'hello']]);
    expect(await afterReload()).toEqual([['tx', 'confirmed', 'hello']]);
  });

  it.each<[string, () => unknown]>([
    ['a round that is not past', () => ({ 'current-round': LAST_VALID })],
    [
      'an error',
      () => {
        throw new Error('offline');
      },
    ],
  ])('stays pending after %s, without an error', async (_, answer) => {
    mockIndexer.mockImplementation(async () => ({
      transactions: [],
      ...(answer() as object),
    }));
    await load();
    expect(mockIndexer).toHaveBeenCalledTimes(1);
    expect(onScreen()).toEqual([['tx', 'pending', 'hello']]);
    expect(store().lastError).toBeNull();
    expect(store().isLoading).toBe(false);
  });

  const expired = { 'current-round': LAST_VALID + 1, transactions: [] };
  it.each<[string, () => Promise<unknown>, string[][]]>([
    [
      'it was confirmed meanwhile',
      async () => {
        const [message] = inStore();
        useMessagesStore.setState({
          threads: {
            [FRIEND]: {
              ...store().threads[FRIEND],
              messages: [{ ...message, status: 'confirmed' }],
            },
          },
        });
      },
      [['tx', 'confirmed', 'hello']],
    ],
    ['another account was loaded', async () => switchTo(OTHER.addr), []],
  ])('ignores an answer when %s', async (_, change, expected) => {
    const answer = deferred<unknown>();
    mockIndexer.mockReturnValue(answer.promise);
    const loading = load();
    await flush();
    expect(mockIndexer).toHaveBeenCalledTimes(1);
    expect(store().isLoading).toBe(false);
    await change();
    answer.resolve(expired);
    await loading;
    expect(onScreen()).toEqual(expected);
    expect(inStorage()).toEqual([['tx', 'pending', 'hello']]);
  });

  it('is not asked about while it is being sent, or without a last round', async () => {
    const gate = deferred();
    mockSubmit.mockImplementation(async () => {
      await gate.promise;
      return unclear();
    });
    mockIndexer.mockResolvedValue({ 'current-round': 5, transactions: [] });
    const { outcome } = send('second');
    await flush();
    store().addMessage({
      id: 'FROM-OLDER-VERSION',
      threadId: FRIEND,
      direction: 'sent',
      content: 'old',
      timestamp: 1,
      status: 'pending',
    });
    await load();
    expect(mockIndexer.mock.calls.map(([, query]) => query.txid)).toEqual([id]);
    gate.resolve();
    await outcome;
    mockIndexer.mockClear();
    await load();
    expect(mockIndexer).toHaveBeenCalledTimes(2);
  });
});

describe('a pending message that an older version saved', () => {
  const old: Message = {
    id: 'OLD',
    threadId: FRIEND,
    direction: 'sent',
    content: 'old',
    timestamp: 1,
    status: 'pending',
  };
  beforeEach(async () => {
    store().addMessage(old);
    await flush();
    await reload();
  });
  const load = () => store().fetchThreadMessages(ME.addr, FRIEND);

  it('has no last round to compare with, so it stays pending', async () => {
    await load();
    expect(mockIndexer).not.toHaveBeenCalled();
    expect(onScreen()).toEqual([['tx', 'pending', 'old']]);
  });

  it('is confirmed when a chat load has it', async () => {
    jest.mocked(messagingService.fetchMessages).mockResolvedValueOnce({
      messages: [{ ...old, status: 'confirmed', confirmedRound: 42 }],
      failed: [],
      confirmedIds: [],
      fetched: 1,
      oldestRound: 42,
    });
    await load();
    expect(inStore()).toMatchObject([
      { id: 'OLD', status: 'confirmed', confirmedRound: 42 },
    ]);
  });
});

// Older versions left such a message out of storage. One that is there anyway
// has nothing that could end its spinner.
it('drops a stored message that is pending without an ID', async () => {
  await AsyncStorage.setItem(
    `@messages/${ME.addr}`,
    JSON.stringify({
      [FRIEND]: {
        friendAddress: FRIEND,
        messages: [
          {
            id: 'pending-legacy',
            threadId: FRIEND,
            direction: 'sent',
            content: 'x',
            timestamp: 1,
            status: 'pending',
          },
        ],
        lastMessageTimestamp: 1,
        unreadCount: 0,
      },
    })
  );
  expect(await afterReload()).toEqual([]);
});
