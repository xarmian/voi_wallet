import type algosdk from 'algosdk';
import { AppLockSignal } from '@/services/secure/appLockState';
import { encodeNote } from '../codec';
import { seal } from '../groupKeys';
import { keyToSendUnder, sealMessage } from '../sendKey';
import { acceptKeyUpdate, type OpenedKey } from '../trust';
import {
  a,
  b,
  auth,
  authMap,
  bytes,
  created,
  creation,
  key,
  list,
  nonce,
  payment,
  ring,
  update,
} from './fixtures';

type Tx = algosdk.indexerModels.Transaction;
interface Query {
  address: string;
  role: string;
  prefix: string;
  rekey?: boolean;
  min?: number;
  max?: number;
  next?: string;
  size: number;
}
const mockDisk = new Map<string, string>();
export const disk = mockDisk;
export const writes = jest.fn(async (k: string, v: string) => {
  mockDisk.set(k, v);
});
const mockStorage = {
  setItem: writes,
  getItem: async (k: string) => mockDisk.get(k) ?? null,
  removeItem: async (k: string) => {
    mockDisk.delete(k);
  },
  getAllKeys: async () => [...mockDisk.keys()],
};
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: mockStorage,
}));

export const chain: Tx[] = [];
export const noteText = (tx: Tx) => new TextDecoder().decode(tx.note);
const mockLastRound = jest.fn<Promise<bigint>, []>();
export const lastRound = mockLastRound;
const mockHealth = jest.fn();
export const health = mockHealth;
const mockSearch = jest.fn<
  Promise<{ transactions: Tx[]; nextToken?: string; currentRound?: bigint }>,
  [Query]
>();
export const search = mockSearch;
const mockAuth = jest.fn();
export const readSigner = mockAuth;
const mockLookup = jest.fn();
export const lookupTransaction = mockLookup;
/** What the indexer's REST API answers, at `round`, to a search by ID. */
export const idReply = (
  round: number,
  found: { id: string; round: number }[] = []
) => ({
  'current-round': round,
  transactions: found.map((t) => ({ id: t.id, 'confirmed-round': t.round })),
});
const mockSearchById = jest.fn<Promise<ReturnType<typeof idReply>>, [string]>();
export const searchById = mockSearchById;
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getLastRound: mockLastRound,
      getAccountRekeyInfo: mockAuth,
      getIndexerClient: () => ({
        makeHealthCheck: () => ({ do: mockHealth }),
        lookupTransactionByID: (id: string) => ({ do: () => mockLookup(id) }),
        searchForTransactions() {
          const q = { prefix: '' } as Query;
          let txId = '';
          return {
            txid(x: string) {
              txId = x;
              return this;
            },
            address(x: string) {
              q.address = x;
              return this;
            },
            addressRole(x: string) {
              q.role = x;
              return this;
            },
            rekeyTo(x: boolean) {
              q.rekey = x;
              return this;
            },
            notePrefix(x: Uint8Array) {
              q.prefix = new TextDecoder().decode(x);
              return this;
            },
            minRound(x: number) {
              q.min = x;
              return this;
            },
            maxRound(x: number) {
              q.max = x;
              return this;
            },
            nextToken(x: string) {
              q.next = x;
              return this;
            },
            limit(x: number) {
              q.size = x;
              return this;
            },
            do: () => mockSearch(q),
            doRaw: async () =>
              new TextEncoder().encode(
                JSON.stringify(await mockSearchById(txId))
              ),
          };
        },
      }),
    }),
  },
}));
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
// As the production table holds it: base32 of the ID's own text, 84 characters.
// IDs that a test made up stay as they are.
function mimirTxId(txId: string) {
  if (!/^[A-Z2-7]{52}$/.test(txId)) return txId;
  let bits = '';
  for (const c of txId) bits += c.charCodeAt(0).toString(2).padStart(8, '0');
  return bits.replace(
    /.{1,5}/g,
    (b) => ALPHABET[parseInt(b.padEnd(5, '0'), 2)]
  );
}
export const row = (tx: Tx, id: number) => ({
  id,
  txid: mimirTxId(tx.id!),
  receiver: tx.paymentTransaction!.receiver,
  sender: tx.sender,
  round: Number(tx.confirmedRound),
  intra: Number(tx.intraRoundOffset),
  timestamp: 123,
  note: noteText(tx),
});
export const rows: ReturnType<typeof row>[] = [];
const mockPage = jest.fn<
  Promise<{ data: typeof rows; error?: string }>,
  [string, number, number]
>();
export const page = mockPage;
export const newest = jest.fn();
const mockClient = jest.fn();
export const client = mockClient;
jest.mock('@/services/supabase', () => ({
  getSupabaseClient: () => mockClient(),
}));
beforeEach(() => {
  mockAuth.mockReset().mockResolvedValue({ isRekeyed: false });
  mockLookup.mockReset().mockImplementation(async (id: string) => ({
    transaction: chain.find((t) => t.id === id),
    currentRound: 1000n,
  }));
  mockSearchById.mockReset().mockImplementation(async (id) =>
    idReply(
      1000,
      chain
        .filter((t) => t.id === id)
        .map((t) => ({ id, round: Number(t.confirmedRound) }))
    )
  );
  mockHealth.mockReset().mockResolvedValue({ round: 1000n });
  mockLastRound.mockReset().mockResolvedValue(1000n);
  disk.clear();
  chain.length = 0;
  rows.length = 0;
  AppLockSignal.setUnlocked(true);
  mockClient.mockReturnValue({
    schema: (name: string) => ({
      from: (table: string) => ({
        select: (columns: string) => ({
          eq: (field: string, r: string) => ({
            order: (order: string, options: { ascending: boolean }) => ({
              limit: (n: number) => {
                if (
                  [name, table, columns, field, order].join('/') !==
                    'voiwallet/group_notes/id/receiver/id' ||
                  options.ascending !== false ||
                  n !== 1
                )
                  throw Error('Invalid query');
                return newest(r);
              },
            }),
            gt: (id: string, after: number) => ({
              order: (order: string) => ({
                limit: (n: number) => {
                  if (
                    [name, table, field, id, order].join('/') !==
                    'voiwallet/group_notes/receiver/id/id'
                  )
                    throw Error('Invalid query');
                  return mockPage(r, after, n);
                },
              }),
            }),
          }),
        }),
      }),
    }),
  });
  newest.mockReset().mockResolvedValue({ data: [] });
  mockPage.mockReset().mockImplementation(async (r, after, n) => ({
    data: rows.filter((x) => x.receiver === r && x.id > after).slice(0, n),
  }));
  mockSearch.mockReset().mockImplementation(async (q) => ({
    currentRound: 1000n,
    transactions: chain.filter(
      (t) =>
        (q.role === 'sender' ? t.sender : t.paymentTransaction?.receiver) ===
          q.address &&
        (q.rekey ? !!t.rekeyTo : noteText(t).startsWith(q.prefix)) &&
        Number(t.confirmedRound) >= (q.min ?? 0) &&
        Number(t.confirmedRound) <= (q.max ?? Infinity)
    ),
  }));
});
export const known = { known: new Set([a.addr]) };
export const text = 'Private test message 123';
export function message(open: OpenedKey, round = 24) {
  const note = sealMessage(
    keyToSendUnder(open, authMap)!,
    a.addr,
    text,
    bytes(round, 24)
  );
  return payment(note, open.note.receiver, a.addr, a, round);
}
export async function history(signer = b, roster = list) {
  const create = await created(roster);
  const { group, invite, candidate } = creation(roster);
  const accept = payment(
    encodeNote({
      type: 4,
      keyId: create.keyId,
      sealed: seal(
        { type: 4, listHash: create.listHash },
        group,
        b.addr,
        key,
        nonce
      ),
    }),
    group,
    b.addr,
    signer,
    22
  );
  const tx = candidate();
  chain.push(invite, tx, accept);
  const change = update(create, 75).txn();
  const opened = await acceptKeyUpdate(change, create, ring, auth);
  if (opened.kind !== 'opened') throw Error('Fixture update rejected');
  return { create, group, accept, change, opened, tx };
}
export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
