import { refreshHistory, findOrigin, keyNotes, listProofs } from './history';

import { memberAlerts } from './members';
import { readChatKeyState } from '../chatKeyRecords';
import {
  type AnyState,
  type ProposalState,
  type GroupProposalState,
  markOldKeys,
  proposalStates,
  withProposalFacts,
  withWithdrawalCheck,
  type ProposalEvent,
} from './proposals';
import type { ChangeView } from './changeShape';
import algosdk from 'algosdk';
import nacl from 'tweetnacl';
import { NetworkService } from '@/services/network';
import { messagingNetworkId } from '../messagingNetwork';
import { submissionStatus, startSubmission } from './submit';
import { readAuthAddress, type ChatKeyPosition } from '../chatKeyRecords';
import { isEarlier } from '../chatKeys';
import { withMessagingDeadline } from '../requestDeadline';
import { isImpossibleCursor } from '../syncCursor';
import { turnTaker } from '../turnTaker';
import { decodeNote } from './codec';
import { readGroupFile, sameCreate } from './groupFile';
import { joinReads, lookupPayment } from './joinReads';
import { addKeyUpdates, restoreUpdates } from './updates';
import {
  findCreates,
  findInvites,
  findInvitesByCreators,
  findKeyUpdates,
  findNotes,
  GroupSearchCut,
  newestNoteId,
  readNewNotes,
} from './notes';
import {
  groupSession,
  inForceAccounts,
  joinId,
  pendingJoins,
  pendingCreations,
  type PendingCreation,
  type OpenGroup,
} from './session';
import {
  GroupListConflict,
  mergeAccountGroups,
  readAccountGroups,
  readBlocked,
  readGroup,
  rewindGroupCursor,
  saveGroup,
  trimUpdates,
  type ReadCursor,
  updateMembership,
  forgetMembership,
  updateAccountGroups,
  type AccountGroups,
  type GroupSnapshot,
  type LocalGroup,
} from './storage';
import {
  closedOrigin,
  acceptCreate,
  acceptNote,
  checkListForJoin,
  newestKey,
  oldestFirst,
  payment,
  reopenKeyNote,
  verifyOwnMembership,
} from './trust';
import type { GroupNote, GroupRing } from './types';

type Transaction = algosdk.indexerModels.Transaction;
type Session = ReturnType<typeof groupSession>;
type AlertRead = 'force' | 'auto' | 'skip';
interface Options {
  alertRead?: (group: string) => AlertRead;
  known?: ReadonlySet<string>;
  includeUnknown?: boolean;
  refresh?: boolean;
  forceDiscovery?: boolean;
  deferDiscovery?: boolean;
  focusedGroup?: () => string | undefined;
  onGroup?: (live: OpenGroup, local: LocalGroup) => void;
  onInvite?: (live: OpenGroup) => void;
}
interface Candidate {
  own: boolean;
  row: GroupNote;
  tx: Transaction;
}
const initial = { id: null, round: null };
async function needsRewind(receiver: string, id: number) {
  const newest = await newestNoteId(receiver).catch(() => null);
  return isImpossibleCursor(id, newest);
}
const auth = (a: string) =>
  withMessagingDeadline(readAuthAddress(a, { fresh: true }), 'group signer');
const position = ({ round, intra }: ChatKeyPosition) => ({ round, intra });
function readBound(
  live: OpenGroup,
  input: Transaction | GroupNote,
  account: string,
  readAuth: typeof auth,
  reads?: Parameters<typeof acceptNote>[6]
) {
  const row = 'txId' in input ? input : payment(input);
  const binding = row && live.lists.at(row);
  if (!binding)
    return { kind: 'rejected' as const, reason: 'non-member' as const };
  return acceptNote(
    input,
    binding,
    live.lists.keysFor(live.keys, binding),
    account,
    readAuth,
    undefined,
    reads,
    live.lists.current
  );
}
const matches = (live: OpenGroup, local: LocalGroup) =>
  sameCreate(local, live.create.note);
const newestFirst = (a: ChatKeyPosition, b: ChatKeyPosition) =>
  b.round - a.round || b.intra - a.intra;
const oldest = (a: Candidate, b: Candidate) => newestFirst(b.row, a.row);

function inviteFrom(account: string, blocked: Set<string>, tx: Transaction) {
  const row = payment(tx);
  if (!row || row.receiver !== account || blocked.has(row.sender)) return;
  const note = decodeNote(row.note);
  if (!note || note === 'unknown' || note.type !== 3) return;
  return { group: note.group, row, tx, own: false };
}

class Reader {
  settledCreation?: PendingCreation;
  private checked = new Set<OpenGroup>();
  private searched = new Set<OpenGroup>();
  private triedHistory = new Set<OpenGroup>();
  private joins?: Transaction[];
  private deferredCreates = new Map<string, Candidate[]>();
  private takeTurns = turnTaker();
  private histories = new Map<OpenGroup, GroupNote[]>();

  finish() {
    // Later pages can still bring messages under an older key.
    for (const [live, notes] of this.histories) trimUpdates(live, notes);
  }

  constructor(
    private session: Session,
    private data: AccountGroups
  ) {}

  private async loadUpdates(live: OpenGroup, minRound: number) {
    const transactions = await findKeyUpdates(
      live.create.note.receiver,
      live.lists.current?.list.members ?? [],
      minRound
    );
    this.session.check(live);
    const signers = new Map<string, Promise<string>>();
    function signerOf(account: string) {
      const signer = signers.get(account) ?? auth(account);
      signers.set(account, signer);
      return signer;
    }
    await addKeyUpdates(
      this.session,
      live,
      transactions,
      signerOf,
      this.takeTurns
    );
  }

  private async updates(live: OpenGroup, keyId?: Uint8Array) {
    const held = () =>
      keyId ? live.keys.filter((k) => nacl.verify(k.keyId, keyId)) : [];
    if (!this.searched.has(live) && !held().length) {
      await this.loadUpdates(
        live,
        live.keys.length
          ? newestKey(live.keys).note.round
          : live.create.note.round
      );
      this.session.check(live);
      this.searched.add(live);
    }
    // A closed key can repeat the commitment of one that opens here.
    if (
      !keyId ||
      live.searchedHistory ||
      this.triedHistory.has(live) ||
      held().some((k) => k.kind === 'opened')
    )
      return;
    this.triedHistory.add(live);
    try {
      await this.loadUpdates(live, live.create.note.round);
      this.session.check(live);
      live.searchedHistory = true;
    } catch (error) {
      this.session.check(live);
      live.searchedHistory = error instanceof GroupSearchCut;
    }
  }

  private async open(
    address: string,
    saved: GroupSnapshot | null,
    invite?: Transaction,
    candidates?: Transaction[],
    joined?: (live: OpenGroup) => Promise<boolean>
  ) {
    const { ring, check, get, install } = this.session;
    let live = get(address);
    if (!live) {
      let create;
      if (saved) {
        create = reopenKeyNote(saved.file.create, ring);
        if (create.kind === 'rejected' && saved.file.changes.length)
          create = closedOrigin(saved.file.create);
      } else {
        const local = this.data.groups[address];
        const round = Number(invite?.confirmedRound ?? local?.createRound);
        const txs =
          candidates ??
          (await findCreates(address, [
            { sender: invite?.sender ?? this.session.account, round },
          ]));
        check();
        create = await acceptCreate({
          candidates:
            local?.state === 'joined'
              ? txs.filter((tx) =>
                  sameCreate(local, {
                    sender: tx.sender,
                    round: Number(tx.confirmedRound),
                    intra: Number(tx.intraRoundOffset),
                  })
                )
              : txs,
          invite,
          ring,
        });
      }
      if (
        create.kind === 'rejected' &&
        !invite &&
        !candidates &&
        this.data.groups[address]?.state === 'joined'
      ) {
        const anchor = await findOrigin(address, ring);
        if (anchor && sameCreate(this.data.groups[address], anchor))
          create = closedOrigin(anchor);
      }
      if (create.kind === 'rejected') {
        check();
        if (invite && create.reason === 'wrap')
          return {
            cannotOpen: true,
            creator: invite.sender,
            createRound: Number(invite.confirmedRound),
          } as const;
        return;
      }
      live = install(create);
    }
    check(live);
    if (!this.checked.has(live)) {
      await refreshHistory(
        this.session,
        live,
        saved?.file,
        auth,
        undefined,
        saved?.notes
      );
      check(live);
      this.checked.add(live);
    }
    await restoreUpdates(
      this.session,
      live,
      saved?.file.keyUpdates ?? [],
      this.takeTurns
    );
    check(live);
    if (!live.checkedUpdates) {
      await this.updates(live);
      check(live);
    }
    if (
      !saved ||
      live.lists.changes.length !== saved.file.changes.length ||
      keyNotes(live, 11).some(
        (k) => !saved.file.listNotes.some((n) => n.txId === k.txId)
      ) ||
      keyNotes(live, 2).some(
        (k) => !saved.file.keyUpdates.some((n) => n.txId === k.txId)
      ) ||
      live.lists.changes.some(
        (c, i) => c.proposal && !saved.file.changes[i]?.proposal
      )
    ) {
      const save = (claim?: 'joined' | 'invited') =>
        saveGroup(
          live.create.note,
          keyNotes(live, 2),
          [],
          saved?.file.cursor ?? initial,
          false,
          claim,
          listProofs(live)
        );
      let snapshot;
      try {
        snapshot = await save();
      } catch (error) {
        if (!(error instanceof GroupListConflict) || !joined) throw error;
        check(live);
        const claim = (await joined(live)) ? 'joined' : 'invited';
        check(live);
        snapshot = await save(claim);
      }
      this.histories.set(live, snapshot.notes);
      check(live);
    }
    return live;
  }

  private async verifyJoin(live: OpenGroup, candidates: Candidate[]) {
    const { account, check } = this.session;
    const { note } = live.create;
    if (note.sender === account) {
      const own = candidates.find(
        ({ own, row }) =>
          own &&
          row.txId === note.txId &&
          row.note === note.note &&
          row.round === note.round &&
          row.intra === note.intra
      );
      const initial = live.lists.at(note);
      if (own && initial) {
        const proof = await verifyOwnMembership(
          own.tx,
          initial,
          account,
          auth,
          live.lists.current
        );
        check(live);
        if (proof.kind === 'verified') return position(note);
        if (proof.reason === 'auth-unavailable')
          throw Error('Group signer unavailable');
      }
    }
    for (const tx of this.joins ?? []) {
      if (
        tx.sender !== account ||
        tx.paymentTransaction?.receiver !== live.create.note.receiver
      )
        continue;
      const row = payment(tx);
      const fields = row && decodeNote(row.note);
      if (!fields || fields === 'unknown' || fields.type !== 4) continue;
      await this.updates(live, fields.keyId);
      check(live);
      const result = await readBound(live, tx, account, auth);
      check(live);
      if (result.kind === 'accept') return position(result.note);
      if (result.kind === 'rejected' && result.reason === 'auth-unavailable')
        throw Error('Group signer unavailable');
    }
  }

  private async joinedUnder(live: OpenGroup, candidates: Candidate[]) {
    const local = this.data.groups[live.create.note.receiver];
    if (local?.state === 'joined') return matches(live, local);
    return !!(await this.verifyJoin(live, candidates));
  }

  private async openCandidates(group: string, candidates: Candidate[]) {
    const { account, check } = this.session;
    const inviteKey = (tx: Transaction) => tx.sender + '/' + tx.confirmedRound;
    const invites = candidates.filter((c) => !c.own);
    const bySenderAndRound = new Map(
      invites.map(({ tx }) => [inviteKey(tx), tx])
    );
    const txs = candidates.filter((c) => c.own).map((c) => c.tx);
    if (invites.length) {
      const found = await findCreates(
        group,
        invites.map((c) => c.row)
      );
      check();
      for (const tx of found)
        if (tx.sender !== account && bySenderAndRound.has(inviteKey(tx)))
          txs.push(tx);
    }
    let closed;
    txs.sort(oldestFirst);
    for (const tx of txs) {
      const live = await this.open(
        group,
        null,
        bySenderAndRound.get(inviteKey(tx)),
        [tx],
        (live) => this.joinedUnder(live, candidates)
      );
      if (live && 'cannotOpen' in live) {
        closed ??= live;
        continue;
      }
      check(live);
      if (live) return live;
    }
    if (
      invites.length ||
      this.joins?.some((t) => t.paymentTransaction?.receiver === group)
    ) {
      const notes = await findNotes({
        address: group,
        role: 'receiver',
        type: 11,
      });
      if (notes.length) {
        const anchor = await findOrigin(group, this.session.ring);
        check();
        if (anchor) {
          const live = this.session.install(closedOrigin(anchor));
          await refreshHistory(this.session, live, undefined, auth);
          check(live);
          this.checked.add(live);
          const invite = invites.find(({ row }) =>
            live.keys.some((k) => {
              const fields = decodeNote(k.note.note);
              const binding = live.lists.at(k.note);
              return (
                fields &&
                fields !== 'unknown' &&
                fields.type === 11 &&
                k.kind === 'opened' &&
                binding &&
                isEarlier(binding.note, row) &&
                binding.list.members.some((m) => m.account === row.sender) &&
                binding.list.members.some((m) => m.account === account)
              );
            })
          );
          const joined = await this.verifyJoin(live, candidates);
          if (!joined) {
            if (!invite || live.membership !== 'member' || !live.lists.current)
              return;
            const result = await checkListForJoin(
              live.lists.current,
              account,
              joinReads(auth)
            );
            if (result.kind !== 'allowed') return;
            live.inviter = invite.row.sender;
          }
          return this.open(group, null, undefined, [], async () => !!joined);
        }
      }
    }
    return closed;
  }

  private async discoverGroup(
    group: string,
    candidates: Candidate[],
    openIgnored = false
  ) {
    const { account, check } = this.session;
    const local = this.data.groups[group];
    if (local?.state === 'ignored' && !openIgnored) return;
    const unjoined = local?.state === 'ignored' ? 'ignored' : 'invited';
    const saved = await readGroup(group);
    check();
    let live;
    try {
      live =
        local?.state === 'joined' &&
        saved &&
        sameCreate(local, saved.file.create)
          ? await this.open(group, saved)
          : await this.openCandidates(group, candidates);
    } catch (error) {
      if (error instanceof GroupListConflict && local?.state !== 'joined') {
        this.data.groups[group] = {
          ...local,
          cannotOpen: undefined,
          state: unjoined,
          creator: error.creator,
          createRound: error.createRound,
          createIntra: error.createIntra,
        };
      }
      throw error;
    }
    if (live && 'cannotOpen' in live) {
      check();
      if (local?.state !== 'joined')
        this.data.groups[group] = {
          ...local,
          ...live,
          createIntra: undefined,
          state: unjoined,
        };
      return;
    }
    check(live);
    if (!live) {
      const checked = this.session.get(group);
      if (
        local?.state === 'invited' &&
        ((!saved && candidates.length > 0) || checked?.membership === 'removed')
      )
        delete this.data.groups[group];
      return;
    }
    const note = live.create.note;
    if (local?.state === 'joined') return;
    if (live.historyStatus === 'unchecked')
      throw Error('Group signer unavailable');
    const joinedAt = await this.verifyJoin(live, candidates);
    if (!joinedAt && live.membership === 'removed') {
      if (local?.state === 'invited') delete this.data.groups[group];
      return;
    }
    check(live);
    const inForce = joinedAt ? inForceAccounts(live) : undefined;
    this.data.groups[group] = {
      ...local,
      cannotOpen: undefined,
      creator: note.sender,
      createRound: note.round,
      createIntra: note.intra,
      state: joinedAt ? 'joined' : unjoined,
      joinedAt: local?.joinedAt ?? joinedAt,
      ...(inForce && {
        member: inForce.includes(account),
        memberChanges: live.lists.changes.length,
      }),
    };
    // A join found here starts push now; a set read before a change may be stale.
    if (inForce) updateMembership(group, inForce);
  }

  // Discovery skips ignored invites, so opening one from Ignored must find its create.
  async discoverIgnored(group: string, blocked: Set<string>) {
    if (this.data.groups[group]?.state !== 'ignored') return;
    const { account, check } = this.session;
    this.joins ??= await findNotes({
      address: account,
      role: 'sender',
      type: 4,
    });
    check();
    const exact = await findInvites(account, group);
    check();
    const transactions = exact.cut
      ? await findInvitesByCreators(account, group)
      : exact.transactions;
    check();
    const candidates: Candidate[] = [];
    for (const tx of transactions) {
      const invite = inviteFrom(account, blocked, tx);
      if (invite?.group === group) candidates.push(invite);
    }
    if (!candidates.length) return;
    candidates.sort(oldest);
    await this.discoverGroup(group, candidates, true);
  }

  async discover(
    options: Options,
    blocked: Set<string>,
    full: boolean,
    failed: string[]
  ) {
    const { account, check } = this.session;
    const creation = pendingCreations.get(account);
    const expired =
      creation &&
      (await (await import('./sendReads')).pastLastValid(creation.lastValid));
    check();
    const [invites, creates, joins] = await Promise.all([
      findInvites(account).catch(() => undefined),
      findNotes({ address: account, role: 'sender', type: 1 }),
      findNotes({ address: account, role: 'sender', type: 4 }),
    ]);
    check();
    if (!invites && !creates.length && !joins.length)
      throw Error('Group invites unavailable');
    this.joins = joins;
    const pending = new Map<string, Candidate[]>();
    function add(group: string, candidate: Candidate) {
      const list = pending.get(group) ?? [];
      list.push(candidate);
      pending.set(group, list);
    }
    for (const tx of creates) {
      const row = payment(tx);
      if (row?.sender !== account) continue;
      const local = this.data.groups[row.receiver];
      if (local?.state === 'joined' && local.creator !== account) continue;
      add(row.receiver, { row, tx, own: true });
    }
    const joinedGroups = new Set(
      joins.map((tx) => tx.paymentTransaction?.receiver)
    );
    for (const tx of invites?.transactions ?? []) {
      const invite = inviteFrom(account, blocked, tx);
      if (!invite) continue;
      const local = this.data.groups[invite.group];
      if (local?.state === 'ignored' || local?.state === 'joined') continue;
      add(invite.group, invite);
    }
    for (const list of pending.values()) list.sort(oldest);
    let complete = !!invites;
    const counts = [0, 0];
    const newest = [...pending].sort(([, a], [, b]) =>
      newestFirst(a.at(-1)!.row, b.at(-1)!.row)
    );
    // An own accept can outlive the invite. Verify it under its historical list.
    for (const group of joinedGroups) {
      if (!group || pending.has(group)) continue;
      const state = this.data.groups[group]?.state;
      if (state !== 'joined' && state !== 'ignored') newest.push([group, []]);
    }
    for (const [group, initialCandidates] of newest) {
      let candidates = initialCandidates;
      if (!joinedGroups.has(group) && !candidates.some((c) => c.own)) {
        const contact = candidates.find((c) =>
          options.known?.has(c.row.sender)
        );
        const section = contact ? 0 : 1;
        if (counts[section] >= 20) continue;
        counts[section]++;
        if (!contact && !options.includeUnknown) {
          const { row } = candidates.at(-1)!;
          this.data.groups[group] ??= {
            state: 'invited',
            creator: row.sender,
            createRound: row.round,
            createIntra: undefined,
          };
          continue;
        }
      }
      try {
        const joined = this.data.groups[group]?.state === 'joined';
        // The record of a joined group already names the creator that counts.
        if (!joined && (!invites || invites.cut)) {
          const exact = await findInvites(account, group);
          check();
          const transactions = exact.cut
            ? await findInvitesByCreators(account, group)
            : exact.transactions;
          check();
          candidates = candidates.filter((c) => c.own);
          for (const tx of transactions) {
            const invite = inviteFrom(account, blocked, tx);
            if (invite?.group === group) candidates.push(invite);
          }
          if (!candidates.length && !joinedGroups.has(group)) continue;
          candidates.sort(oldest);
        }
        if (!full && joined) {
          this.deferredCreates.set(group, candidates);
          continue;
        }
        await this.discoverGroup(group, candidates);
      } catch (error) {
        check();
        if (!(error instanceof GroupListConflict)) complete = false;
        failed.push(group);
      }
      check();
    }
    this.data.discovered = complete;
    if (
      creation &&
      (this.data.groups[creation.group]?.state === 'joined' ||
        (complete &&
          expired &&
          !creates.some(
            (tx) =>
              tx.sender === account &&
              tx.paymentTransaction?.receiver === creation.group
          )))
    ) {
      this.settledCreation = creation;
    }
  }

  private paymentReads = new Map<string, Promise<Transaction | undefined>>();
  // A single account sync can process multiple groups at the same time.
  private proofSlots = Array.from({ length: 4 }, () => Promise.resolve());
  private limited<T>(task: () => Promise<T>) {
    const read = this.proofSlots.shift()!.then(() => {
      this.session.check();
      return task();
    });
    this.proofSlots.push(
      read.then(
        () => {},
        () => {}
      )
    );
    return read;
  }
  private readPayment = (id: string) => {
    const existing = this.paymentReads.get(id);
    if (existing) return existing;
    const read = this.limited(() => lookupPayment(id));
    this.paymentReads.set(id, read);
    return read;
  };

  private async proposals(
    live: OpenGroup,
    rows: GroupNote[],
    onUnknown: () => void
  ) {
    const { check, account } = this.session;
    const list =
      live.lists.current?.list ??
      live.lists.lists.filter(Boolean).at(-1)?.list ??
      live.create.list;
    if (!rows.length) return [];
    const network = NetworkService.getInstance(messagingNetworkId());
    const params = await withMessagingDeadline(
      network.getSuggestedParams(),
      'group minimum fee'
    );
    const reads = {
      minFee: BigInt(params.minFee),
      readPayment: this.readPayment,
    };
    const unconfirmed = new Set<string>();
    const withdrawalKey = (id: Uint8Array, sender: string) =>
      algosdk.bytesToBase64(id) + '/' + sender;
    const events: ProposalEvent[] = [];
    const signers = new Map<string, Promise<string>>();
    function signer(address: string) {
      const result = signers.get(address) ?? auth(address);
      signers.set(address, result);
      return result;
    }
    const responses: OpenGroup['verifiedResponses'] = new Map();
    const readEvent = (row: GroupNote) => {
      // A later indexer outage must not undo a verified withdrawal.
      const cached = live.verifiedResponses.get(row.txId);
      if (
        cached &&
        cached.note.round === row.round &&
        cached.note.intra === row.intra &&
        cached.note.sender === row.sender &&
        cached.note.note === row.note
      )
        return cached;
      return readBound(live, row, account, signer, reads);
    };
    for (let i = 0; i < rows.length; i += 4) {
      check(live);
      const batch = await Promise.all(rows.slice(i, i + 4).map(readEvent));
      for (const event of batch) {
        if (event.kind === 'unknown') onUnknown();
        if (event.kind === 'unconfirmedWithdraw')
          unconfirmed.add(withdrawalKey(event.proposalId, event.note.sender));
        if (event.kind !== 'proposal') continue;
        events.push(event);
        if (event.type === 8 || event.type === 9)
          responses.set(event.note.txId, event);
      }
      await this.takeTurns();
    }
    check(live);
    live.verifiedResponses = responses;
    // The stored history can roll over between an approval and its proposal.
    const proposed = new Set<string>();
    const seen = new Set<string>();
    for (const event of events) {
      if (event.type === 6 || event.type === 10)
        proposed.add(algosdk.bytesToBase64(event.view.txns[0].rawTxID()));
      if (event.type === 7) {
        seen.add(event.note.txId);
        live.earlyApprovals.set(event.note.txId, event);
      }
    }
    for (const [id, event] of live.earlyApprovals) {
      if (!proposed.has(algosdk.bytesToBase64(event.proposalId))) continue;
      if (!seen.has(id)) events.push(event);
      else live.earlyApprovals.delete(id);
    }
    while (live.earlyApprovals.size > 1000)
      live.earlyApprovals.delete(live.earlyApprovals.keys().next().value!);
    if (!proposed.size) return [];
    const now = Number(
      await withMessagingDeadline(network.getLastRound(), 'group round')
    );
    check(live);
    const states = proposalStates(events, live.lists, now);
    const time = Date.now();
    const credited = new Set(states.flatMap((s) => [...s.approvals.keys()]));
    const current = new Map<string, string>();
    const [results] = await Promise.all([
      Promise.allSettled(
        states.map((state) =>
          this.limited(() => {
            check(live);
            if (
              state.view.kind === 'change' &&
              (state.status === 'changed' || state.status === 'membersChanged')
            )
              return Promise.resolve(undefined);
            const original = live.lists.at(state.note)!.list;
            return submissionStatus(state, now, original.threshold);
          })
        )
      ),
      ...list.members
        .filter((m) => credited.has(m.account))
        .map(async (m) => {
          const address = await signer(m.account).catch(() => undefined);
          if (address) current.set(m.account, address);
        }),
    ]);
    check(live);
    markOldKeys(states, live.lists, current);
    const previous = new Map(
      [...live.proposals, ...live.changeProposals].map((p) => [p.view.id, p])
    );
    const updated = states.map((state, i) => {
      const id = state.view.id;
      if (
        state.approvals.has(account) ||
        state.withdrawn ||
        now > state.view.lastValid
      )
        live.pendingApprovals.delete(id);
      const held = unconfirmed.has(
        withdrawalKey(state.view.txns[0].rawTxID(), state.proposer)
      );
      if (held) state = withWithdrawalCheck(state, true, now);
      const result = results[i];
      // Only confirmation can change an earlier payment, even if the
      // group's signer has since returned to the same address.
      if (state.fromEarlierList) {
        if (
          result.status !== 'fulfilled' ||
          result.value?.status !== 'confirmed'
        )
          return state;
        return withProposalFacts(state, live.lists.at(state.note)!.list, now, {
          confirmed: new Set([id]),
        });
      }
      if (result.status === 'fulfilled') {
        const next = result.value
          ? withProposalFacts(state, list, now, {
              submitted: new Map([[id, result.value]]),
            })
          : state;
        try {
          if (
            live.membership === 'member' &&
            live.historyStatus === 'ok' &&
            next.status !== 'membersChanged' &&
            next.status !== 'changed'
          )
            void startSubmission(next, list, now);
          return next;
        } catch {
          // A failed assembly affects only this payment.
        }
      }
      const prior = previous.get(id);
      if (!prior || state.withdrawn) return state;
      return withWithdrawalCheck(prior, state.unconfirmedWithdraw, now);
    });
    live.proposalRound = now;
    live.proposalTime = time;
    return updated;
  }

  private async process(live: OpenGroup, notes: GroupNote[], saving = false) {
    const proposalRows: GroupNote[] = [];
    const { account, check } = this.session;
    const accepted: GroupNote[] = [];
    const seen = new Set<string>();
    const cached = new Map(live.messages.map((m) => [m.note.txId, m]));
    const cachedAccepts = new Map(live.accepts.map((n) => [n.txId, n]));
    const messages: OpenGroup['messages'] = [];
    const unreadable: GroupNote[] = [];
    const accepts: GroupNote[] = [];
    let unknown = false;
    for (const note of notes) {
      if (seen.has(note.txId)) continue;
      const members = live.lists.at(note)?.list.members;
      if (members && !members.some((m) => m.account === note.sender)) continue;
      seen.add(note.txId);
      if (!members?.some((m) => m.account === account)) {
        // Keep ciphertext for a later sync that can open the list.
        if (saving) accepted.push(note);
        continue;
      }
      const previous = cached.get(note.txId);
      if (
        previous &&
        previous.note.round === note.round &&
        previous.note.intra === note.intra &&
        previous.note.sender === note.sender &&
        previous.note.note === note.note
      ) {
        accepted.push(note);
        messages.push({ ...previous, note });
        continue;
      }
      const accept = cachedAccepts.get(note.txId);
      if (
        accept &&
        accept.round === note.round &&
        accept.intra === note.intra &&
        accept.sender === note.sender &&
        accept.note === note.note
      ) {
        accepted.push(accept);
        accepts.push(accept);
        continue;
      }
      const fields = decodeNote(note.note);
      if (!fields) continue;
      if (fields !== 'unknown') {
        const keyId = 'keyId' in fields ? fields.keyId : undefined;
        if (fields.type === 2 || keyId) {
          await this.updates(live, keyId);
          check(live);
        }
        if ('wraps' in fields || fields.type === 3) continue;
        if (fields.type >= 6 && fields.type <= 10) {
          // Keep ciphertext even if a proof is unavailable. Only the final
          // pass over all pages can decide whether a withdrawal exists.
          if (saving) accepted.push(note);
          else proposalRows.push(note);
          continue;
        }
      }
      let input: GroupNote | Transaction = note;
      if (
        fields !== 'unknown' &&
        fields.type === 4 &&
        note.sender === account
      ) {
        this.joins ??= await findNotes({
          address: account,
          role: 'sender',
          type: 4,
        });
        check(live);
        const tx = this.joins.find(
          (t) => t.id === note.txId && t.sender === account
        );
        if (!tx) {
          // Keep the row for a later sync when the indexer has the transaction.
          if (saving) accepted.push(note);
          continue;
        }
        input = tx;
      }
      const result = await readBound(live, input, account, auth);
      check(live);
      if (result.kind === 'rejected') {
        if (
          (result.reason !== 'unknown-key' &&
            result.reason !== 'message-context') ||
          fields === 'unknown' ||
          fields.type !== 5
        )
          continue;
        unreadable.push(note);
        accepted.push(note);
      } else {
        accepted.push(result.note);
        if (result.kind === 'message') messages.push(result);
        else if (result.kind === 'accept') accepts.push(result.note);
        else unknown = true;
      }
      await this.takeTurns();
      check(live);
    }
    let proposals: AnyState[] = live.allProposals;
    if (!saving) {
      try {
        proposals = await this.proposals(live, proposalRows, () => {
          unknown = true;
        });
        check(live);
        live.proposalReadFailed = false;
      } catch {
        check(live);
        live.proposalReadFailed = true;
      }
    } else proposals = [];

    for (const proposal of proposals) accepted.push(proposal.note);
    return { accepted, messages, accepts, unreadable, unknown, proposals };
  }

  private async reconcileLocal(live: OpenGroup) {
    const { account, check } = this.session;
    // Every synced proposal, including one a member change voided.
    for (const state of live.allProposals) {
      const id = state.view.id;
      live.localProposals.delete(id);
      if (
        state.approvals.has(account) ||
        state.withdrawn ||
        state.status === 'expired' ||
        state.status === 'changed' ||
        state.status === 'membersChanged'
      )
        live.localApprovals.delete(id);
    }
    if (!live.localProposals.size && !live.localApprovals.size) return;
    const network = NetworkService.getInstance(messagingNetworkId());
    // An empty history skips the round read used for synced proposals.
    if (!live.allProposals.length || live.proposalReadFailed) {
      const round = await withMessagingDeadline(
        network.getLastRound(),
        'group round'
      ).catch(() => undefined);
      check(live);
      if (round !== undefined) {
        live.proposalRound = Number(round);
        live.proposalTime = Date.now();
      }
    }
    const round = live.proposalRound;
    async function lookup(txId: string) {
      try {
        return await withMessagingDeadline(
          network.getAlgodClient().pendingTransactionInformation(txId).do(),
          'proposal note confirmation'
        );
      } catch {
        // Algod can forget a confirmed note. A missing result alone proves nothing.
        return undefined;
      }
    }
    await Promise.all([
      ...Array.from(live.localProposals, async ([id, local]) => {
        if (round !== undefined && round > local.view.lastValid) {
          live.localProposals.delete(id);
          return;
        }
        if (local.status !== 'posting' || !local.txId) return;
        const info = await lookup(local.txId);
        if (live.localProposals.get(id) !== local || local.status !== 'posting')
          return;
        if (info?.confirmedRound && info.confirmedRound > 0n) {
          local.status = 'waiting';
          local.confirmedAt = Date.now();
          local.signed = undefined;
        } else {
          const expired =
            round !== undefined &&
            local.lastValid !== undefined &&
            round > local.lastValid;
          if (!expired && !info?.poolError) return;
          local.status = 'failed';
          // An expired note can never land, so a retry signs a new one.
          if (expired) local.signed = undefined;
        }
      }),
      ...Array.from(live.localApprovals, async ([id, approval]) => {
        const expired =
          round !== undefined &&
          approval.lastValid !== undefined &&
          round > approval.lastValid;
        if (!expired && !(await lookup(approval.txId))?.poolError) return;
        if (live.localApprovals.get(id) !== approval) return;
        live.localApprovals.delete(id);
        live.pendingApprovals.set(id, approval.signatures);
      }),
    ]);
  }

  async syncGroup(
    group: string,
    alertRead?: Options['alertRead'],
    refresh = false
  ) {
    const { account, check } = this.session;
    const creates = this.deferredCreates.get(group);
    if (creates) {
      await this.discoverGroup(group, creates);
      check();
    }
    const local = this.data.groups[group];
    if (local?.state !== 'joined') throw Error('Group not joined');
    let saved = await readGroup(group);
    check();
    if (saved && !sameCreate(local, saved.file.create)) saved = null;
    let invite: Transaction | undefined;
    if (!saved && local.creator !== account) {
      const invites = await findNotes({
        address: account,
        role: 'receiver',
        type: 3,
        inviteGroup: group,
        minRound: local.createRound,
        maxRound: local.createRound,
      });
      check();
      invite = invites.find((t) => {
        const row = payment(t);
        const fields = row && decodeNote(row.note);
        return (
          row?.sender === local.creator &&
          fields &&
          fields !== 'unknown' &&
          fields.type === 3 &&
          fields.group === group
        );
      });
    }
    const live = await this.open(
      group,
      saved,
      invite,
      undefined,
      async (live) => matches(live, local)
    );
    if (!live || 'cannotOpen' in live || !matches(live, local))
      throw Error('Cannot open group');
    check(live);
    let notes = saved?.notes ?? [];
    let olderDropped = !!saved?.file.chunks?.first;
    const held = new Set(notes.map((n) => n.txId));
    const save = async (
      batch: GroupNote[],
      cursor: ReadCursor,
      indexed = false
    ) => {
      check(live);
      const fresh = indexed ? batch : batch.filter((n) => !held.has(n.txId));
      if (
        live.lists.changes.some((c) => !c.proposal) &&
        fresh.some((n) => n.note.startsWith('voi-grp:v1:CgAA'))
      ) {
        await refreshHistory(
          this.session,
          live,
          saved?.file,
          auth,
          undefined,
          fresh
        );
        check(live);
      }
      const { accepted } = await this.process(live, fresh, true);
      check(live);
      const snapshot = await saveGroup(
        live.create.note,
        keyNotes(live, 2),
        accepted,
        cursor,
        indexed,
        undefined,
        listProofs(live)
      );
      check(live);
      notes = snapshot.notes;
      olderDropped = !!snapshot.file.chunks?.first;
      this.histories.set(live, notes);
      for (const n of notes) held.add(n.txId);
    };
    let start = saved?.file.cursor ?? initial;
    if (refresh && start.id) {
      const rewind = await needsRewind(group, start.id);
      check(live);
      if (rewind) {
        start = await rewindGroupCursor(group, start.id);
        check(live);
      }
    }
    await readNewNotes(group, start, save, (batch, cursor) =>
      save(batch, cursor, true)
    );
    check(live);
    const previousKeyCount = live.keys.length;
    const result = await this.process(live, notes);
    check(live);
    if (live.keys.length !== previousKeyCount) {
      const snapshot = await saveGroup(
        live.create.note,
        keyNotes(live, 2),
        [],
        initial,
        false,
        undefined,
        listProofs(live)
      );
      this.histories.set(live, snapshot.notes);
      check(live);
    }
    if (!live.proposalReadFailed) {
      live.allProposals = result.proposals;
      live.proposals = result.proposals.filter(
        (p): p is ProposalState =>
          p.view.kind !== 'change' &&
          p.status !== 'membersChanged' &&
          p.status !== 'changed'
      );
      live.changeProposals = result.proposals.filter(
        (p): p is GroupProposalState<ChangeView> => p.view.kind === 'change'
      );
    }
    const current = live.lists.current;
    if (live.historyStatus === 'readOnly') {
      // An unmatched history says nothing about membership, so push stops.
      this.data.groups[group] = {
        ...local,
        member: false,
        memberChanges: live.lists.changes.length,
      };
      forgetMembership(group);
    }
    if (live.historyStatus === 'ok' && live.membership !== 'unknown') {
      this.data.groups[group] = {
        ...local,
        member: live.membership === 'member',
        memberChanges: live.lists.changes.length,
      };
      // Without a readable current list, the roster in force is unknown here.
      if (!current) forgetMembership(group);
    }
    if (current && live.historyStatus === 'ok') {
      if (live.lists.changes.length)
        updateMembership(
          group,
          current.list.members.map((m) => m.account)
        );
      const mode = alertRead?.(group) ?? 'auto';
      if (mode === 'force') live.alertTime = undefined;
      await refreshAlerts(live, account, () => check(live), mode === 'skip');
    }
    if (live.localProposals.size || live.localApprovals.size) {
      await this.reconcileLocal(live);
      check(live);
    }
    live.messages = result.messages;
    live.accepts = result.accepts;
    live.unreadable = result.unreadable;
    live.unknown = result.unknown;
    live.olderDropped = olderDropped;
    live.newest = live.keys.length
      ? newestKey(live.keys).note
      : live.create.note;
    for (const n of result.accepted)
      if (isEarlier(live.newest, n)) live.newest = n;
    if (!local.readTo) {
      const last =
        local.joinedAt && isEarlier(live.newest, local.joinedAt)
          ? local.joinedAt
          : live.newest;
      this.data.groups[group] = {
        ...this.data.groups[group],
        readTo: position(last),
      };
    }
    return live;
  }
}

const running = new Map<string, Promise<unknown>>();
async function run<T>(
  source: GroupRing,
  work: (reader: Reader, data: AccountGroups, session: Session) => Promise<T>
) {
  const session = groupSession(source);
  const { account, check } = session;
  const previous = running.get(account);
  const job = (async () => {
    await previous?.catch(() => undefined);
    check();
    const before = await readAccountGroups(account);
    check();
    const data = { ...before, groups: { ...before.groups } };
    const reader = new Reader(session, data);
    const result = await work(reader, data, session).finally(() =>
      reader.finish()
    );
    check();
    const merged = await updateAccountGroups(account, (current) => {
      check();
      const next = mergeAccountGroups(before, data, current);
      // Another creation can start while an earlier search is still running.
      if (
        pendingCreations.get(account) !== reader.settledCreation &&
        pendingCreations.has(account)
      )
        next.discovered = false;
      return next;
    });
    check();
    if (
      reader.settledCreation &&
      reader.settledCreation === pendingCreations.get(account)
    )
      pendingCreations.delete(account);
    if (pendingJoins.size) {
      for (const [group, local] of Object.entries(merged.groups))
        if (local.state === 'joined')
          pendingJoins.delete(joinId(account, group));
    }
    return { result, merged };
  })();
  running.set(account, job);
  try {
    const result = await job;
    check();
    return result;
  } finally {
    if (running.get(account) === job) running.delete(account);
  }
}

function inbox(data: AccountGroups, options: Options, blocked: Set<string>) {
  const known: string[] = [],
    unknown: string[] = [];
  for (const [group, local] of Object.entries(data.groups).sort(
    (a, b) => b[1].createRound - a[1].createRound
  )) {
    if (local.state !== 'invited' || blocked.has(local.creator)) continue;
    const section = options.known?.has(local.creator) ? known : unknown;
    if (section.length < 20) section.push(group);
  }
  return { known, unknown, account: data };
}

async function savedInvite(session: Session, group: string, local: LocalGroup) {
  const file = await readGroupFile(group);
  session.check();
  // A record made from an invite alone can't tell same-round creates apart.
  if (
    !file ||
    local.createIntra === undefined ||
    !sameCreate(local, file.create)
  )
    return;
  let live = session.get(group);
  if (!live) {
    const create = reopenKeyNote(file.create, session.ring);
    if (create.kind !== 'opened' && !file.changes.length) return;
    live = session.install(
      create.kind === 'opened' ? create : closedOrigin(file.create)
    );
  }
  if (live.create.note.txId !== file.create.txId) return;
  if (file.changes.length || live.historyStatus === 'unchecked') {
    await refreshHistory(session, live, file, auth);
    session.check(live);
    await restoreUpdates(session, live, file.keyUpdates);
  }
  return live;
}

// Discovery skips ignored invitations. A join sent from there still needs
// its own signed accept, even after an earlier poll found nothing.
async function settleJoins(session: Session, data: AccountGroups) {
  const { account, check } = session;
  for (const [group, local] of Object.entries(data.groups)) {
    const id = joinId(account, group);
    const pending = pendingJoins.get(id);
    if (!pending || local.state === 'joined') continue;
    try {
      const { pastLastValid } = await import('./sendReads');
      check();
      const expired = await pastLastValid(pending.lastValid);
      check();
      const tx = await lookupPayment(pending.txId).catch((error) => {
        if (
          (error as { response?: { status?: number } })?.response?.status !==
          404
        )
          throw error;
        return undefined;
      });
      check();
      if (!tx) {
        if (expired && pendingJoins.get(id) === pending)
          pendingJoins.delete(id);
        continue;
      }
      if (tx.sender !== account) continue;
      const live = await savedInvite(session, group, local);
      check(live);
      if (!live) continue;
      const result = await readBound(live, tx, account, auth);
      check(live);
      if (result.kind === 'accept') {
        const joinedAt = position(result.note);
        const inForce = inForceAccounts(live);
        data.groups[group] = {
          ...local,
          state: 'joined',
          createIntra: live.create.note.intra,
          joinedAt,
          readTo: joinedAt,
          ...(inForce && {
            member: inForce.includes(account),
            memberChanges: live.lists.changes.length,
          }),
        };
        // A set read for another account before a change may be stale.
        if (inForce) updateMembership(group, inForce);
      }
    } catch {
      // An unavailable lookup cannot rule out a payment.
      check();
    }
  }
}

async function sync(ring: GroupRing, options: Options, full: boolean) {
  const failed: string[] = [];
  let discoveryFailed = false;
  const { result: blocked, merged } = await run(
    ring,
    async (reader, data, session) => {
      const { account, check } = session;
      const blocked = new Set(await readBlocked());
      check();
      try {
        let discover =
          full ||
          options.refresh ||
          options.forceDiscovery ||
          options.includeUnknown ||
          !data.discovered ||
          pendingCreations.has(account);
        if (!full && options.deferDiscovery) {
          // Reading new invites would commit their cursor without examining them.
          data.discovered = false;
          discover = false;
        } else if (!full && options.refresh && data.invites.id) {
          // Refresh already searches the indexer for invites. Only replay the
          // incremental feed when it needs a new starting point.
          const rewind = await needsRewind(account, data.invites.id);
          check();
          if (rewind) {
            data.invites = { ...data.invites, id: null };
            try {
              await readNewNotes(account, data.invites, async (_, cursor) => {
                check();
                data.invites = cursor;
              });
            } catch {
              // Discovery can still run, and the next poll can retry the read.
              check();
            }
          }
        } else if (!discover) {
          await readNewNotes(account, data.invites, async (notes, cursor) => {
            check();
            data.invites = cursor;
            if (
              notes.some((n) => {
                const fields = decodeNote(n.note);
                return (
                  !blocked.has(n.sender) &&
                  fields &&
                  fields !== 'unknown' &&
                  fields.type === 3
                );
              })
            )
              discover = true;
          });
          check();
        }
        if (discover) {
          await reader.discover(options, blocked, full, failed);
          discoveryFailed = !data.discovered;
          check();
        }
      } catch (error) {
        check();
        if (full) throw error;
        discoveryFailed = true;
        data.discovered = false;
      }
      if (!full) {
        if (pendingJoins.size) {
          await settleJoins(session, data);
          check();
        }
        if (options.onInvite) {
          const { known, unknown } = inbox(data, options, blocked);
          for (const g of options.includeUnknown
            ? [...known, ...unknown]
            : known) {
            if (data.groups[g].cannotOpen || failed.includes(g)) continue;
            try {
              const live = await savedInvite(session, g, data.groups[g]);
              check(live);
              if (live) options.onInvite(live);
            } catch {
              check();
              failed.push(g);
            }
          }
        }
        const joined = Object.keys(data.groups).filter(
          (g) => data.groups[g].state === 'joined'
        );
        for (let i = 0; i < joined.length; i += 4) {
          const focus = options.focusedGroup?.();
          const priority = focus ? joined.indexOf(focus, i) : -1;
          if (priority > i) joined.splice(i, 0, ...joined.splice(priority, 1));
          const results = await Promise.allSettled(
            joined.slice(i, i + 4).map(async (g) => {
              const live = await reader.syncGroup(
                g,
                options.alertRead,
                options.refresh
              );
              check(live);
              const local = data.groups[g];
              if (
                options.focusedGroup?.() === g &&
                live.newest &&
                (!local.readTo || isEarlier(local.readTo, live.newest))
              ) {
                data.groups[g] = { ...local, readTo: position(live.newest) };
              }
              if (live.proposalReadFailed) failed.push(g);
              options.onGroup?.(live, data.groups[g]);
            })
          );
          check();
          results.forEach((result, offset) => {
            if (result.status === 'rejected') failed.push(joined[i + offset]);
          });
        }
      }
      return blocked;
    }
  );
  return { ...inbox(merged, options, blocked), failed, discoveryFailed };
}

export const GroupService = {
  openInvite: async (
    ring: GroupRing,
    group: string,
    onOpen?: (live: OpenGroup) => void
  ) => {
    const session = groupSession(ring);
    const { account, check } = session;
    const data = await readAccountGroups(account);
    check();
    const blocked = new Set(await readBlocked());
    check();
    function availableInvite({ groups }: AccountGroups) {
      const local = groups[group];
      if (!local || local.state === 'joined' || blocked.has(local.creator))
        throw Error('Invite unavailable');
      return local;
    }
    let local = availableInvite(data);
    if (local.cannotOpen) return { kind: 'cannotOpen' } as const;
    let live = await savedInvite(session, group, local);
    check(live);
    if (!live && local.state === 'ignored') {
      const { merged } = await run(ring, async (reader) =>
        reader.discoverIgnored(group, blocked)
      );
      check();
      local = availableInvite(merged);
      if (local.cannotOpen) return { kind: 'cannotOpen' } as const;
      live = await savedInvite(session, group, local);
      check(live);
    }
    if (!live) return { kind: 'retry' } as const;
    onOpen?.(live);
    check(live);
    if (live.membership !== 'member' || !live.lists.current)
      return { kind: 'retry' } as const;
    const result = await checkListForJoin(
      live.lists.current,
      account,
      joinReads(auth)
    );
    check(live);
    if (result.kind !== 'allowed') return result;
    const { fees } = await import('./sendReads');
    check(live);
    const { total } = await fees({ account, group, check }, 0, 0);
    check(live);
    return { ...result, fee: total };
  },
  prepareSend: async (
    ...args: Parameters<typeof import('./sendReads').prepareSend>
  ) => (await import('./sendReads')).prepareSend(...args),
  joinGroup: async (...args: Parameters<typeof import('./send').joinGroup>) =>
    (await import('./send')).joinGroup(...args),
  sendGroupMessage: async (
    ...args: Parameters<typeof import('./send').sendGroupMessage>
  ) => (await import('./send')).sendGroupMessage(...args),
  discover: (ring: GroupRing, options: Options = {}) =>
    sync(ring, options, true),
  syncAccount: (ring: GroupRing, options: Options = {}) =>
    sync(ring, options, false),
  syncGroup: async (
    ring: GroupRing,
    group: string,
    alertRead?: Options['alertRead']
  ) => {
    const { result } = await run(ring, (reader) =>
      reader.syncGroup(group, alertRead)
    );
    return result;
  },
};

async function refreshAlerts(
  live: OpenGroup,
  account: string,
  check: () => void,
  skipRead = false
) {
  const binding = live.lists.current;
  if (!binding) return;
  const waiting = new Map<string, string>();
  for (const p of live.changeProposals)
    if (
      p.status === 'waiting' ||
      p.status === 'scheduled' ||
      p.status === 'sending'
    )
      for (const { after } of p.view.updated)
        waiting.set(after.account, p.view.id);
  if (skipRead || (live.alertTime && Date.now() - live.alertTime < 300000)) {
    for (const alert of live.alerts)
      alert.proposalId = waiting.get(alert.account);
    return;
  }
  const checks = new Map<
    string,
    { authAddress: string; canApprove: boolean; chatKey?: Uint8Array }
  >();
  const { members } = binding.list;
  for (let i = 0; i < members.length; i += 8) {
    await Promise.all(
      members.slice(i, i + 8).map(async (m) => {
        const address = await auth(m.account).catch(() => undefined);
        if (!address || address === m.signer) return;
        const state = await readChatKeyState(m.account, { fresh: true }).catch(
          () => undefined
        );
        const { MultiAccountWalletService } = await import('@/services/wallet');
        const { AccountType } = await import('@/types/wallet');
        const local = await MultiAccountWalletService.findAccountByAddress(
          address
        ).catch(() => undefined);
        const canApprove =
          local?.type !== AccountType.FALCON &&
          algosdk.couldBeCurvePoint(algosdk.decodeAddress(address).publicKey) &&
          (state?.kind !== 'current' || state.signerKind === 'ed25519') &&
          state?.kind !== 'unchecked';
        checks.set(m.account, {
          authAddress: address,
          canApprove,
          chatKey:
            state?.kind === 'current' && state.authAddress === address
              ? state.publicKey
              : undefined,
        });
      })
    );
    check();
  }
  if (live.lists.current !== binding) return;
  live.alerts = memberAlerts(binding.list, account, checks, waiting);
  live.alertTime = Date.now();
}
