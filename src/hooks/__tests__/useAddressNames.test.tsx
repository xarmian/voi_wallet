import { act, renderHook } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import type { NameInfo } from '@/services/names';
import { NetworkId } from '@/types/network';
import { NAME_BATCH_SIZE, useAddressNames } from '../useAddressNames';

let mockNetwork: string = NetworkId.VOI_MAINNET;
const mockGetName = jest.fn();
const mockGetNames = jest.fn();
const mockGetNameProvider = jest.fn();
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
}));
jest.mock('@/services/names', () => ({
  getNameProvider: (id: string) => mockGetNameProvider(id),
}));

const addresses = Array.from({ length: 45 }, (_, i) => makeAddress(i));
const [first, second, third] = addresses;
type Names = Map<string, NameInfo | null>;

function resultsFor(chunk: string[]): Names {
  return new Map(
    chunk.map((address) => [
      address,
      address === second ? null : { address, name: 'alice.voi' },
    ])
  );
}

function pendingLookup() {
  let resolve!: (names: Names) => void;
  const promise = new Promise<Names>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  mockNetwork = NetworkId.VOI_MAINNET;
  mockGetNameProvider.mockReturnValue({
    getName: mockGetName,
    getNames: mockGetNames,
  });
  mockGetNames
    .mockReset()
    .mockImplementation(async (chunk) => resultsFor(chunk));
});

it('starts all batches together and merges unique nonempty addresses including misses', async () => {
  const pending = pendingLookup();
  mockGetNames.mockReturnValueOnce(pending.promise);
  const { result } = await renderHook(useAddressNames, {
    initialProps: [first, '', ...addresses, second],
  });

  expect(NAME_BATCH_SIZE).toBe(20);
  const chunks: string[][] = mockGetNames.mock.calls.map(([chunk]) => chunk);
  expect(chunks.map((chunk) => chunk.length)).toEqual([20, 20, 5]);
  expect(chunks.flat().sort()).toEqual([...addresses].sort());
  expect(mockGetName).not.toHaveBeenCalled();
  expect(result.current.size).toBe(25);

  await act(async () => pending.resolve(resultsFor(chunks[0])));
  expect(result.current).toEqual(resultsFor(addresses));
  expect(result.current.get(second)).toBeNull();
});

it('keeps the same map and skips completed lookups, including null results', async () => {
  const { result, rerender } = await renderHook(useAddressNames, {
    initialProps: [first, second],
  });
  const names = result.current;
  await rerender([first, second]);
  await rerender([second, first, first, '']);
  expect(result.current).toBe(names);
  expect(mockGetNames).toHaveBeenCalledTimes(1);

  await rerender([first, second, third]);
  expect(mockGetNames).toHaveBeenLastCalledWith([third]);
});

it('requests only the new page and retains the first page when it finishes last', async () => {
  const pending = pendingLookup();
  mockGetNames.mockReturnValueOnce(pending.promise);
  const { result, rerender } = await renderHook(useAddressNames, {
    initialProps: [first],
  });
  await rerender([first, second, third]);
  expect(mockGetNames).toHaveBeenCalledTimes(2);
  expect(mockGetNames.mock.calls[1][0].slice().sort()).toEqual(
    [second, third].sort()
  );
  expect(result.current).toEqual(resultsFor([second, third]));
  await act(async () => pending.resolve(resultsFor([first])));
  expect(result.current).toEqual(resultsFor([first, second, third]));
});

it('clears names on a network switch and ignores late results from the old network', async () => {
  const { result, rerender } = await renderHook(useAddressNames, {
    initialProps: [first],
  });
  expect(result.current).toEqual(resultsFor([first]));
  const oldLookup = pendingLookup();
  mockGetNames.mockReturnValueOnce(oldLookup.promise);
  await rerender([first, third]);

  const newLookup = pendingLookup();
  const getNames = jest.fn().mockReturnValue(newLookup.promise);
  mockNetwork = NetworkId.ALGORAND_MAINNET;
  mockGetNameProvider.mockReturnValue({ getName: mockGetName, getNames });
  await rerender([first, third]);
  expect(result.current.size).toBe(0);
  expect(mockGetNameProvider).toHaveBeenLastCalledWith(mockNetwork);
  expect(getNames).toHaveBeenCalledTimes(1);
  expect(getNames.mock.calls[0][0].slice().sort()).toEqual(
    [first, third].sort()
  );

  const names: Names = new Map([
    [first, null],
    [third, { address: third, name: 'alice.algo' }],
  ]);
  await act(async () => newLookup.resolve(names));
  expect(result.current).toEqual(names);
  await act(async () => oldLookup.resolve(resultsFor([third])));
  expect(result.current).toEqual(names);
});

it('returns an empty map without a name provider', async () => {
  mockGetNameProvider.mockReturnValue(null);
  const { result } = await renderHook(useAddressNames, {
    initialProps: [first],
  });
  expect(result.current.size).toBe(0);
  expect(mockGetNames).not.toHaveBeenCalled();
  expect(mockGetName).not.toHaveBeenCalled();
});

it('keeps successful batches when another rejects and leaves that batch unresolved', async () => {
  mockGetNames.mockRejectedValueOnce(new Error('Request failed'));
  const { result, rerender } = await renderHook(useAddressNames, {
    initialProps: addresses,
  });
  await rerender([...addresses]);
  expect(mockGetNames).toHaveBeenCalledTimes(3);
  const [, [middle], [last]] = mockGetNames.mock.calls;
  expect(result.current).toEqual(resultsFor([...middle, ...last]));
});
