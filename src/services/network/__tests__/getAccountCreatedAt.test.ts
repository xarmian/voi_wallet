import algosdk from 'algosdk';
import { NetworkService } from '../index';
import { NetworkId } from '@/types/network';

// When an account was created, from this network's indexer: the account's
// created-at round, then that block's timestamp.
const ADDRESS = algosdk.encodeAddress(new Uint8Array(32));

function fakeIndexer({
  account,
  block,
}: {
  account: () => Promise<unknown>;
  block: () => Promise<unknown>;
}) {
  const calls: unknown[][] = [];
  const client = {
    lookupAccountByID: (address: string) => {
      calls.push(['lookupAccountByID', address]);
      const builder = {
        exclude: (value: string) => {
          calls.push(['exclude', value]);
          return builder;
        },
        do: account,
      };
      return builder;
    },
    lookupBlock: (round: bigint) => {
      calls.push(['lookupBlock', round]);
      const builder = {
        headerOnly: (value: boolean) => {
          calls.push(['headerOnly', value]);
          return builder;
        },
        do: block,
      };
      return builder;
    },
  };
  return { client, calls };
}

let service: NetworkService;
beforeEach(() => {
  service = NetworkService.getInstance(NetworkId.ALGORAND_MAINNET);
});

it("reads the created-at round's block timestamp, in milliseconds", async () => {
  const { client, calls } = fakeIndexer({
    account: async () => ({ account: { createdAtRound: BigInt(1234) } }),
    block: async () => ({ timestamp: 1_700_000_000 }),
  });
  (service as any).indexerClient = client;
  await expect(service.getAccountCreatedAt(ADDRESS)).resolves.toBe(
    1_700_000_000_000
  );
  expect(calls).toEqual([
    ['lookupAccountByID', ADDRESS],
    ['exclude', 'all'],
    ['lookupBlock', BigInt(1234)],
    ['headerOnly', true],
  ]);
});

it('is null when the indexer names no created-at round', async () => {
  const block = jest.fn();
  const { client } = fakeIndexer({
    account: async () => ({ account: {} }),
    block,
  });
  (service as any).indexerClient = client;
  await expect(service.getAccountCreatedAt(ADDRESS)).resolves.toBeNull();
  expect(block).not.toHaveBeenCalled();
});

it('is null when the block has no timestamp', async () => {
  const { client } = fakeIndexer({
    account: async () => ({ account: { createdAtRound: BigInt(5) } }),
    block: async () => ({}),
  });
  (service as any).indexerClient = client;
  await expect(service.getAccountCreatedAt(ADDRESS)).resolves.toBeNull();
});

it('a failed read rejects, for the caller to show', async () => {
  const { client } = fakeIndexer({
    account: async () => {
      throw new Error('404 no accounts found');
    },
    block: async () => ({}),
  });
  (service as any).indexerClient = client;
  await expect(service.getAccountCreatedAt(ADDRESS)).rejects.toThrow('404');
});
