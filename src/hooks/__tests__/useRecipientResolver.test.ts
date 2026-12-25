import { act, renderHook } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import type { NameInfo, NameSearchResult } from '@/services/names';
import { NetworkId } from '@/types/network';
import { addressSpellings } from '@/utils/__tests__/addressSpellings';
import { useRecipientResolver } from '../useRecipientResolver';

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;
const ALICE = makeAddress(1);
const BOB = makeAddress(2);

const mockGetAddress = jest.fn<
  Promise<NameInfo | null>,
  [name: string, networkId: string]
>();
const mockSearchNames = jest.fn<
  Promise<NameSearchResult[]>,
  [pattern: string, networkId: string]
>();
jest.mock('@/services/names', () => ({
  getNameProvider: (id: string) => ({
    unresolvedMessage: `Not found on ${id}`,
    isValidNameFormat: (input: string) => /^[a-z]{3,}\.[a-z]+$/.test(input),
    getAddress: (name: string) => mockGetAddress(name, id),
    searchNames: (pattern: string) => mockSearchNames(pattern, id),
  }),
}));

const mockFriendsState = {
  friends: [] as { address: string; nickname?: string }[],
  isInitialized: true,
  isLoading: false,
  lastError: null as string | null,
  initialize: jest.fn(async () => {}),
};
jest.mock('@/store/friendsStore', () => ({
  useNetworkFriends: () => mockFriendsState.friends,
  useFriendsStore: (selector: (state: typeof mockFriendsState) => unknown) =>
    selector(mockFriendsState),
}));

beforeEach(() => {
  jest.useFakeTimers();
  mockGetAddress.mockReset().mockResolvedValue(null);
  mockSearchNames.mockReset().mockResolvedValue([]);
  Object.assign(mockFriendsState, {
    friends: [],
    isInitialized: true,
    isLoading: false,
    lastError: null,
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const wait = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });

/** Lookups that finish only when the test says so, in the order they ran. */
function heldLookups() {
  const held: {
    resolve: (info: NameInfo | null) => void;
    reject: (error: Error) => void;
  }[] = [];
  mockGetAddress.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        held.push({ resolve, reject });
      })
  );
  return held;
}

async function open(networkId: NetworkId = VOI) {
  // Every render's network and address, also of renders replaced at once.
  const renders: [NetworkId, string][] = [];
  const hook = await renderHook(
    (props: { networkId: NetworkId }) => {
      const recipient = useRecipientResolver(props.networkId);
      renders.push([props.networkId, recipient.address]);
      return recipient;
    },
    { initialProps: { networkId } }
  );
  const type = (text: string) =>
    act(async () => hook.result.current.setInput(text));
  const choose = (choice: Parameters<typeof hook.result.current.choose>[0]) =>
    act(async () => hook.result.current.choose(choice));
  return { ...hook, renders, type, choose };
}

it('answers a valid address at once, in its canonical spelling, and asks nobody', async () => {
  const { canonical, alternatives } = addressSpellings();
  const { result, type } = await open();
  for (const spelling of [canonical, ` ${alternatives[0]} `]) {
    await type(spelling);
    expect(result.current).toMatchObject({
      input: spelling,
      address: canonical,
      name: null,
      isSettled: true,
      isResolving: false,
    });
  }
  await wait(1000);
  expect(mockGetAddress).not.toHaveBeenCalled();
  expect(mockSearchNames).not.toHaveBeenCalled();
});

it('ignores the late error of a superseded lookup and stays busy for the current one', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const lookups = heldLookups();
  const { result, type } = await open();
  await type('alice.voi');
  await wait(500);
  expect(result.current.isResolving).toBe(true);
  await type('bob.voi');
  expect(result.current.isResolving).toBe(false);
  await wait(500);

  await act(async () => lookups[0].reject(new Error('offline')));
  expect(result.current).toMatchObject({
    address: '',
    error: null,
    isResolving: true,
    isSettled: false,
  });
  await act(async () => lookups[1].resolve({ name: 'bob.voi', address: BOB }));
  expect(result.current).toMatchObject({
    address: BOB,
    name: 'bob.voi',
    isResolving: false,
  });
});

it('looks the same text up again after a change, and ignores its first lookup', async () => {
  const lookups = heldLookups();
  const { result, type } = await open();
  await type('alice.voi');
  await wait(500);
  await type('bob.voi');
  await type('alice.voi');
  await act(async () =>
    lookups[0].resolve({ name: 'alice.voi', address: ALICE })
  );
  expect(result.current).toMatchObject({ address: '', isSettled: false });

  await wait(500);
  expect(lookups).toHaveLength(2);
  await act(async () =>
    lookups[1].resolve({ name: 'alice.voi', address: BOB })
  );
  expect(result.current.address).toBe(BOB);
});

it('keeps the answer while only the space around the text changes', async () => {
  mockGetAddress.mockResolvedValue({ name: 'alice.voi', address: ALICE });
  const { result, type } = await open();
  await type('alice.voi');
  await wait(500);
  await type('alice.voi ');
  expect(result.current).toMatchObject({ input: 'alice.voi ', address: ALICE });
  await wait(500);
  expect(mockGetAddress).toHaveBeenCalledTimes(1);
});

it('keeps a chosen search result when the lookup of the same text finishes later', async () => {
  const lookups = heldLookups();
  const { result, type, choose } = await open();
  await type('alice.voi');
  await wait(500);
  await choose({ address: BOB, name: 'alice.voi', input: 'alice.voi' });
  await act(async () =>
    lookups[0].resolve({ name: 'alice.voi', address: ALICE })
  );
  await wait(1000);
  expect(result.current).toMatchObject({
    input: 'alice.voi',
    address: BOB,
    name: 'alice.voi',
  });
  expect(mockGetAddress).toHaveBeenCalledTimes(1);
});

it('keeps a choice made just before the delayed lookup of the same text starts', async () => {
  mockGetAddress.mockResolvedValue({ name: 'alice.voi', address: ALICE });
  const { result, type } = await open();
  await type('alice.voi');
  await wait(400);
  await act(async () => {
    result.current.choose({
      address: BOB,
      name: 'alice.voi',
      input: 'alice.voi',
    });
    jest.advanceTimersByTime(100);
  });
  await wait(1000);
  expect(result.current.address).toBe(BOB);
});

it('sets the canonical address and a safe name from a choice', async () => {
  const { canonical, alternatives } = addressSpellings();
  const { result, choose } = await open();
  await choose({ address: alternatives[0], name: 'Sav\u202Eings\u200B' });
  expect(result.current).toMatchObject({
    input: canonical,
    address: canonical,
    name: 'Sav ings',
  });
  await choose({ address: canonical, name: '“Mom”' });
  expect(result.current).toMatchObject({ address: canonical, name: null });
});

it('never takes an invalid address from a choice', async () => {
  const { result, type, choose } = await open();
  await type(ALICE);
  await choose({
    address: 'NOT-AN-ADDRESS',
    name: 'bob.voi',
    input: 'bob.voi',
  });
  expect(result.current).toMatchObject({
    input: 'bob.voi',
    address: '',
    name: null,
    error: 'Invalid address',
  });
  await wait(1000);
  expect(result.current.address).toBe('');
  expect(mockGetAddress).not.toHaveBeenCalled();
});

it('drops the answer on another network and looks the name up there', async () => {
  mockGetAddress.mockResolvedValueOnce({ name: 'alice.voi', address: ALICE });
  const { result, renders, type, rerender } = await open();
  await type('alice.voi');
  await wait(500);
  expect(result.current.address).toBe(ALICE);

  await rerender({ networkId: ALGO });
  expect(result.current).toMatchObject({
    address: '',
    name: null,
    isSettled: false,
  });
  expect(renders).not.toContainEqual([ALGO, ALICE]);
  await wait(500);
  expect(mockGetAddress).toHaveBeenLastCalledWith('alice.voi', ALGO);
  expect(result.current.error).toBe(`Not found on ${ALGO}`);
});

it('reports a lookup that throws, and text that is no name or address', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockGetAddress.mockRejectedValue(new Error('offline'));
  const { result, type } = await open();
  await type('alice.voi');
  await wait(499);
  expect(result.current.error).toBeNull();
  await wait(1);
  expect(result.current).toMatchObject({
    address: '',
    error: "Couldn't look up this name. Check your connection and try again.",
    isResolving: false,
    isSettled: true,
  });
  await type('no name!');
  expect(result.current.error).toBeNull();
  await wait(500);
  expect(result.current.error).toBe('Invalid address');
});

it('waits for the friends list as a running lookup, and goes on when it cannot be loaded', async () => {
  Object.assign(mockFriendsState, { isInitialized: false, isLoading: true });
  const { result, type, rerender } = await open();
  expect(mockFriendsState.initialize).toHaveBeenCalled();
  await type('alice.voi');
  await wait(1500);
  expect(result.current).toMatchObject({ isResolving: true, isSettled: false });
  expect(mockGetAddress).not.toHaveBeenCalled();
  expect(mockSearchNames).not.toHaveBeenCalled();

  Object.assign(mockFriendsState, {
    isLoading: false,
    lastError: 'unreadable',
  });
  await rerender({ networkId: VOI });
  await wait(500);
  expect(mockGetAddress).toHaveBeenCalledWith('alice.voi', VOI);
  expect(mockSearchNames).toHaveBeenCalledWith('alice.voi', VOI);
  expect(result.current.isResolving).toBe(false);
});

describe('text that is part of a nickname', () => {
  const REFUSED = expect.stringMatching(/^Matches one of your nicknames/);
  const friend = { address: BOB, nickname: 'Alice.voi (work)' };

  beforeEach(() => {
    mockGetAddress.mockResolvedValue({ name: 'alice.voi', address: ALICE });
  });

  it('is looked up without an edit once the nickname is gone', async () => {
    mockFriendsState.friends = [friend];
    const { result, type, rerender } = await open();
    await type('alice.voi');
    await wait(499);
    expect(result.current.error).toBeNull();
    await wait(1);
    expect(result.current).toMatchObject({ error: REFUSED, isSettled: true });

    mockFriendsState.friends = [{ ...friend, nickname: 'Al' }];
    await rerender({ networkId: VOI });
    expect(result.current).toMatchObject({ error: null, isSettled: false });
    await wait(499);
    expect(mockGetAddress).not.toHaveBeenCalled();
    await wait(1);
    expect(result.current).toMatchObject({ address: ALICE, error: null });
  });

  it('is not sent when the nickname is added before the lookup starts', async () => {
    const { result, type, rerender } = await open();
    await type('alice.voi');
    await wait(300);
    mockFriendsState.friends = [friend];
    await rerender({ networkId: VOI });
    expect(result.current.error).toBeNull();
    await wait(500);
    expect(result.current).toMatchObject({ address: '', error: REFUSED });
    expect(mockGetAddress).not.toHaveBeenCalled();
    expect(mockSearchNames).not.toHaveBeenCalled();
  });

  it('is refused when the nickname is added while the lookup runs', async () => {
    const lookups = heldLookups();
    const { result, type, rerender } = await open();
    await type('alice.voi');
    await wait(500);
    mockFriendsState.friends = [friend];
    await rerender({ networkId: VOI });
    await act(async () =>
      lookups[0].resolve({ name: 'alice.voi', address: ALICE })
    );
    expect(result.current).toMatchObject({ address: '', isSettled: false });
    await wait(500);
    expect(result.current).toMatchObject({ address: '', error: REFUSED });
    expect(lookups).toHaveLength(1);
  });

  it('keeps an address that was resolved or chosen before the nickname was added', async () => {
    const { result, type, choose, rerender } = await open();
    await type('alice.voi');
    await wait(500);
    mockFriendsState.friends = [friend];
    await rerender({ networkId: VOI });
    await wait(1000);
    expect(result.current).toMatchObject({ address: ALICE, error: null });

    await choose({ address: BOB, name: 'alice.voi', input: 'alice.voi' });
    await wait(1000);
    expect(result.current).toMatchObject({ address: BOB, error: null });
  });
});

it.each([
  ['with a zero-width space', 'ali\u200Bce.voi'],
  ['with a bidirectional control', 'ali\u202Ece.voi'],
  ['that is itself an address', BOB],
])('offers no name %s', async (_kind, name) => {
  const ordinary = [
    { name: 'ali-ce_1.voi', address: ALICE },
    { name: 'sub.alice.algo', address: makeAddress(3) },
  ];
  mockSearchNames.mockResolvedValue([{ name, address: ALICE }, ...ordinary]);
  const { result, type } = await open();
  await type('ali');
  await wait(350);
  expect(result.current.searchResults).toEqual(ordinary);
});

it('offers up to five safe names, one per address, until one is chosen', async () => {
  const { canonical, alternatives } = addressSpellings();
  const found = [
    { name: 'ali.voi', address: canonical },
    { name: 'ali2.voi', address: alternatives[0] },
    { name: '“ali”', address: makeAddress(3) },
    ...[4, 5, 6, 7, 8].map((n) => ({
      name: `ali${n}.voi`,
      address: makeAddress(n),
    })),
  ];
  mockSearchNames.mockResolvedValue(found);
  const { result, type, choose } = await open();
  await type('Ali');
  await wait(349);
  expect(mockSearchNames).not.toHaveBeenCalled();
  await wait(1);
  expect(mockSearchNames).toHaveBeenCalledWith('ali', VOI);
  expect(result.current.searchResults.map(({ name }) => name)).toEqual([
    'ali.voi',
    'ali4.voi',
    'ali5.voi',
    'ali6.voi',
    'ali7.voi',
  ]);

  await choose({ ...found[0], input: 'ali.voi' });
  expect(result.current.searchResults).toEqual([]);
  await wait(1000);
  expect(mockSearchNames).toHaveBeenCalledTimes(1);
});

it('keeps the results up while a name is edited, and drops them with the text', async () => {
  mockSearchNames.mockResolvedValue([{ name: 'ali.voi', address: ALICE }]);
  const { result, type } = await open();
  await type('ali');
  await wait(350);
  await type('alic');
  expect(result.current.searchResults).toHaveLength(1);

  await type('');
  expect(result.current.searchResults).toEqual([]);
  await type('bob');
  expect(result.current.searchResults).toEqual([]);
});
