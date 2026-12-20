import type algosdk from 'algosdk';
import { encodeBase64 } from 'tweetnacl-util';
import { NetworkService } from '@/services/network';
import { getSupabaseClient } from '@/services/supabase';
import { chainTxId } from '../chainTxId';
import { messagingNetworkId } from '../messagingNetwork';
import {
  drainByCursor,
  MAX_DRAIN_PAGES,
  SYNC_CHUNK_PAGES,
} from '../pagination';
import { withMessagingDeadline } from '../requestDeadline';
import { encodeNote, GROUP_NOTE_PREFIX, noteHeader } from './codec';
import { checkGroupRound } from './round';
import { uniqueNotes, type ReadCursor } from './storage';
import { payment } from './trust';
import {
  MAX_GROUP_MEMBERS,
  type GroupNote,
  type GroupNoteType,
  type Member,
} from './types';

const ANY_GROUP_PREFIX = 'voi-grp:';
const MAX_CREATE_SENDERS = MAX_GROUP_MEMBERS * 4;
const PAGE_SIZE = 100;
interface Search {
  address: string;
  role: 'sender' | 'receiver';
  type?: GroupNoteType;
  inviteGroup?: string;
  minRound?: number;
  maxRound?: number;
}
async function indexerSearch(
  { address, role, type, inviteGroup, minRound, maxRound }: Search,
  maxPages = 50
) {
  const indexer =
    NetworkService.getInstance(messagingNetworkId()).getIndexerClient();
  const prefix = inviteGroup
    ? encodeNote({ type: 3, group: inviteGroup })
    : type
      ? GROUP_NOTE_PREFIX + encodeBase64(noteHeader(type))
      : ANY_GROUP_PREFIX;
  const result: algosdk.indexerModels.Transaction[] = [];
  const tokens = new Set<string>();
  let next: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const request = indexer
      .searchForTransactions()
      .address(address)
      .addressRole(role)
      .notePrefix(new TextEncoder().encode(prefix))
      .limit(200);
    if (minRound !== undefined) request.minRound(minRound);
    if (maxRound !== undefined) request.maxRound(maxRound);
    if (next) request.nextToken(next);
    const response = await withMessagingDeadline(
      request.do(),
      'group notes (indexer)'
    );
    let highest = 0n;
    for (const tx of response.transactions) {
      if (tx.confirmedRound !== undefined && tx.confirmedRound > highest)
        highest = tx.confirmedRound;
      if (
        (role === 'receiver' ? tx.paymentTransaction?.receiver : tx.sender) !==
        address
      )
        continue;
      if (minRound !== undefined && Number(tx.confirmedRound) < minRound)
        continue;
      if (maxRound !== undefined && Number(tx.confirmedRound) > maxRound)
        continue;
      result.push(tx);
    }
    await checkGroupRound(highest);
    next = response.nextToken;
    if (!next) return { transactions: result, cut: false };
    if (tokens.has(next)) throw Error('Group search stalled');
    tokens.add(next);
  }
  return { transactions: result, cut: true };
}

export class GroupSearchCut extends Error {}

export async function findNotes(q: Search) {
  const { transactions, cut } = await indexerSearch(q);
  if (cut) throw new GroupSearchCut('Too many group note pages');
  return transactions;
}

export function findInvites(account: string, inviteGroup?: string) {
  return indexerSearch({
    address: account,
    role: 'receiver',
    type: 3,
    inviteGroup,
  });
}

async function searchSenders(
  receiver: string,
  searches: Search[],
  read = findNotes
) {
  const result: algosdk.indexerModels.Transaction[] = [];
  for (let i = 0; i < searches.length; i += 8) {
    const pages = await Promise.all(searches.slice(i, i + 8).map(read));
    for (const page of pages)
      for (const tx of page)
        if (tx.paymentTransaction?.receiver === receiver) result.push(tx);
  }
  return result;
}

function bySender(group: string, searches: Search[]) {
  return searchSenders(group, searches, async (q) => {
    if (q.type !== 1) return findNotes(q);
    const { transactions, cut } = await indexerSearch(q);
    return cut ? [] : transactions;
  });
}

export function findCreatesFrom(group: string, senders: readonly string[]) {
  return searchSenders(
    group,
    [...new Set(senders)].map((address) => ({
      address,
      role: 'sender',
      type: 1,
    }))
  );
}

export async function findInvitesByCreators(account: string, group: string) {
  const creates = await findNotes({
    address: group,
    role: 'receiver',
    type: 1,
  });
  const senders = new Map<string, Search>();
  for (const { sender, confirmedRound } of creates) {
    const round = Number(confirmedRound);
    if (!Number.isSafeInteger(round) || round < 0) continue;
    const search = senders.get(sender);
    if (search) {
      search.minRound = Math.min(search.minRound!, round);
      search.maxRound = Math.max(search.maxRound!, round);
    } else
      senders.set(sender, {
        address: sender,
        role: 'sender',
        inviteGroup: group,
        minRound: round,
        maxRound: round,
      });
  }
  // Outsiders can add create notes from many accounts. A real group has at
  // most one creator per member, so many more senders count as a flood.
  if (senders.size > MAX_CREATE_SENDERS)
    throw new GroupSearchCut('Too many group create senders');
  // Only a sender can fill a search of its own notes, so a cut one is not a
  // creator whose invite can be trusted.
  return searchSenders(account, [...senders.values()], async (q) => {
    const { transactions, cut } = await indexerSearch(q);
    return cut ? [] : transactions;
  });
}

export async function findCreates(
  group: string,
  invites: Pick<GroupNote, 'sender' | 'round'>[]
) {
  const { transactions, cut } = await indexerSearch({
    address: group,
    role: 'receiver',
    type: 1,
    minRound: invites[0].round,
    maxRound: invites.at(-1)!.round,
  });
  if (!cut) return transactions;
  const senders = new Map<string, Search>();
  for (const { sender, round } of invites) {
    const search = senders.get(sender);
    if (search) search.maxRound = round;
    else
      senders.set(sender, {
        address: sender,
        role: 'sender',
        type: 1,
        minRound: round,
        maxRound: round,
      });
  }
  return bySender(group, [...senders.values()]);
}

export async function findKeyUpdates(
  group: string,
  members: Member[],
  minRound: number
) {
  const { transactions, cut } = await indexerSearch(
    { address: group, role: 'receiver', type: 2, minRound },
    3
  );
  if (!cut) return transactions;
  return bySender(
    group,
    members.map(({ account }) => ({
      address: account,
      role: 'sender',
      type: 2,
      minRound,
    }))
  );
}

interface MimirNote {
  id: number;
  txid: string;
  sender: string;
  receiver: string;
  round: number;
  intra: number;
  timestamp: number;
  note: string;
}

export async function newestNoteId(receiver: string): Promise<number | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  const { data, error } = await withMessagingDeadline(
    client
      .schema('voiwallet')
      .from('group_notes')
      .select('id')
      .eq('receiver', receiver)
      .order('id', { ascending: false })
      .limit(1),
    'newest group note id (MIMIR)'
  );
  return error ? null : (data?.[0]?.id ?? null);
}

function drain(receiver: string, id: number | null) {
  const client = getSupabaseClient();
  if (!client) throw Error('MIMIR unavailable');
  return drainByCursor<MimirNote>(
    PAGE_SIZE,
    async (after) => {
      const start = after ?? id ?? 0;
      const { data, error } = await withMessagingDeadline(
        client
          .schema('voiwallet')
          .from('group_notes')
          .select('*')
          .eq('receiver', receiver)
          .gt('id', start)
          .order('id', { ascending: true })
          .limit(PAGE_SIZE),
        'group notes (MIMIR)'
      );
      if (error || !data) throw Error('Group notes unavailable');
      return data as MimirNote[];
    },
    (r) => r.id,
    SYNC_CHUNK_PAGES
  );
}

export async function readNewNotes(
  receiver: string,
  cursor: ReadCursor,
  onPage: (notes: GroupNote[], cursor: ReadCursor) => Promise<void>,
  onIndexer = onPage
): Promise<void> {
  let { id, round } = cursor;
  const held = new Set<string>();
  async function save(rows: GroupNote[], indexed = false) {
    const notes: GroupNote[] = [];
    for (const row of rows) {
      if (
        row.receiver !== receiver ||
        !Number.isSafeInteger(row.round) ||
        row.round < 0 ||
        !Number.isSafeInteger(row.intra) ||
        row.intra < 0 ||
        !row.txId ||
        typeof row.note !== 'string' ||
        !row.note.startsWith(ANY_GROUP_PREFIX)
      )
        continue;
      round = Math.max(round ?? 0, row.round);
      if (!indexed && held.has(row.txId)) continue;
      held.add(row.txId);
      notes.push(row);
    }
    const distinct = uniqueNotes(notes);
    distinct.sort((a, b) => a.round - b.round || a.intra - b.intra);
    await (indexed ? onIndexer : onPage)(distinct, { id, round });
  }
  for (let pages = 0; pages < MAX_DRAIN_PAGES; pages += SYNC_CHUNK_PAGES) {
    let batch;
    try {
      batch = await drain(receiver, id);
      if (batch.rows.length) {
        await checkGroupRound(
          batch.rows.reduce(
            (max, row) => (row.round > max ? row.round : max),
            0
          )
        );
      }
    } catch {
      const txns = await findNotes({
        address: receiver,
        role: 'receiver',
        minRound: Math.max(0, (round ?? 0) - 200),
      });
      const notes = txns.map(payment).filter((n): n is GroupNote => n !== null);
      if (notes.length) await save(notes, true);
      return;
    }
    if (batch.stop === 'stalled-cursor')
      throw Error('Group note cursor stalled');
    for (const row of batch.rows) {
      if (!Number.isSafeInteger(row.id) || row.id <= (id ?? 0))
        throw Error('Group note cursor stalled');
      id = row.id;
    }
    if (batch.rows.length)
      await save(
        batch.rows.map(
          ({ txid, sender, receiver, round, intra, timestamp, note }) => ({
            txId: chainTxId(txid),
            sender,
            receiver,
            round,
            intra,
            time: timestamp * 1000,
            note,
          })
        )
      );
    if (batch.stop === 'complete') return;
  }
}
