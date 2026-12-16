import algosdk from 'algosdk';
import nacl from 'tweetnacl';
import { crypto as platformCrypto } from '@/platform';
import { NetworkService } from '@/services/network';
import { assertActiveNetwork } from '@/services/network/activeNetwork';
import { getNetworkConfig } from '@/services/network/config';
import { SecureKeyManager } from '@/services/secure/keyManager';
import {
  GROUP_REVIEW_TTL_MS,
  isOneGroup,
  sameBytes,
  settleGroup,
  windowed,
} from '@/services/transactions/groupAssembly';
import { noteSurcharge, senderFeeParams } from '@/services/transactions/pqFees';
import { registerWalletBuiltGroup } from '@/services/transactions/walletBuiltGroups';
import { MultiAccountWalletService } from '@/services/wallet';
import { isOwnKeyType } from '@/services/wallet/ownKeyCustody';
import type { NetworkId } from '@/types/network';
import { isSmallOrderPublicKey } from '@/utils/ed25519';
import { readChatKeyState } from '../chatKeyRecords';
import { messagingNetworkId } from '../messagingNetwork';
import { raiseToSize } from '../registration';
import { withMessagingDeadline } from '../requestDeadline';
import { withTimeout } from '@/utils/withTimeout';
import { findNotes } from './notes';
import { creationNoteSize, INVITE_NOTE_SIZE, encodeNote } from './codec';
import { commit, seal, wrap } from './groupKeys';
import {
  MAX_GROUP_MEMBERS,
  MAX_NAME_BYTES,
  type GroupList,
  type Member,
} from './types';
import { cleanGroupName } from './trust';
import { findUnusedAddress } from './unusedAddress';

type MemberReason =
  | 'none'
  | 'v1-only'
  | 'out-of-date'
  | 'unchecked'
  | 'failed'
  | 'falcon'
  | 'duplicate-signer'
  | 'duplicate-account'
  | 'limit'
  | 'unsupported-route';

export class GroupMemberError extends Error {
  constructor(
    readonly account: string,
    readonly reason: MemberReason,
    readonly other?: string
  ) {
    super(`Invalid group member (${reason})`);
    this.name = 'GroupMemberError';
  }
}

export interface BuiltGroupCreation {
  networkId: NetworkId;
  account: string;
  auth: string;
  transactions: string[];
  group: string;
  fees: bigint;
  lastValid: bigint;
}

export async function readMember(account: string): Promise<Member> {
  const state = await readChatKeyState(account, { fresh: true }).catch(() => {
    throw new GroupMemberError(account, 'failed');
  });
  if (state.kind !== 'current') throw new GroupMemberError(account, state.kind);
  if (state.signerKind !== 'ed25519')
    throw new GroupMemberError(account, 'falcon');
  const signer = state.authAddress;
  const { publicKey } = algosdk.decodeAddress(signer);
  if (isSmallOrderPublicKey(publicKey) || !algosdk.couldBeCurvePoint(publicKey))
    throw new GroupMemberError(account, 'unchecked');
  return { account, signer, chatKey: state.publicKey };
}

async function creatorSigner(account: string, networkId: NetworkId) {
  const route = await withMessagingDeadline(
    SecureKeyManager.resolveSigningRoute(account, networkId),
    'group creator'
  ).catch(() => {
    throw new GroupMemberError(account, 'failed');
  });
  if (
    route.kind === 'falcon' ||
    (route.kind === 'unavailable' && route.postQuantum)
  )
    throw new GroupMemberError(account, 'falcon');
  if (route.kind !== 'software')
    throw new GroupMemberError(account, 'unsupported-route');

  // A direct remote signer also resolves to the software route.
  const signer = await MultiAccountWalletService.findAccountByAddress(
    route.signingAddress
  );
  if (!signer || !isOwnKeyType(signer))
    throw new GroupMemberError(account, 'unsupported-route');
  return route.signingAddress;
}

export async function checkCreator(account: string) {
  const networkId = messagingNetworkId();
  assertActiveNetwork(networkId);
  const auth = await creatorSigner(account, networkId);
  const member = await readMember(account);
  if (member.signer !== auth)
    throw new GroupMemberError(account, 'out-of-date');
  return member;
}

async function creationFee(account: string, networkId: NetworkId) {
  const fee = await withMessagingDeadline(
    senderFeeParams(NetworkService.getInstance(networkId), account, networkId),
    'group fee'
  );
  if (fee.scheme !== 'ed25519') throw new GroupMemberError(account, 'falcon');
  return fee;
}

function settlePayments(
  account: string,
  auth: string,
  fee: Awaited<ReturnType<typeof creationFee>>,
  payments: { receiver: string; note: Uint8Array }[]
) {
  const txns = payments.map((payment) =>
    algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender: account,
      receiver: payment.receiver,
      amount: 0n,
      note: payment.note,
      suggestedParams: windowed(fee.params),
    })
  );
  const { minFee } = fee.quote;
  const settled = settleGroup(txns, (tx) => {
    const floor = minFee + noteSurcharge(tx.note.length, minFee);
    if (tx.fee < floor) tx.fee = floor;
    raiseToSize(tx, fee, account !== auth);
  });
  if (!settled) throw Error("The fee couldn't be settled. Nothing was signed.");
  return txns;
}

export async function quoteCreation(
  account: string,
  memberCount: number,
  nameBytes: number
) {
  const networkId = messagingNetworkId();
  assertActiveNetwork(networkId);
  const auth = await creatorSigner(account, networkId);
  const fee = await creationFee(account, networkId);
  // Only the length of each note and the presence of the signer field affect the fee.
  const payments = Array.from({ length: memberCount }, (_, i) => ({
    receiver: account,
    note: new Uint8Array(
      i ? INVITE_NOTE_SIZE : creationNoteSize(memberCount, nameBytes)
    ),
  }));
  return settlePayments(account, auth, fee, payments).reduce(
    (sum, tx) => sum + tx.fee,
    0n
  );
}

export async function waitForCreation(
  { account, group }: BuiltGroupCreation,
  txId: string
) {
  const { untilSeen } = await import('./sendReads');
  let done = false;
  try {
    await withTimeout(
      untilSeen(
        async () => {
          // Account discovery looks for creations sent by this account.
          const notes = await findNotes({
            address: account,
            role: 'sender',
            type: 1,
          });
          return notes.find(
            (tx) => tx.paymentTransaction?.receiver === group && tx.id === txId
          );
        },
        () => {
          if (done) throw Error('Search ended');
        }
      ),
      10000,
      new Error('Search ended')
    );
  } catch {
    // Refresh even if the indexer has not caught up.
  } finally {
    done = true;
  }
}

async function createNote(account: string, group: string, list: GroupList) {
  const random = await platformCrypto.getRandomBytes(88);
  try {
    const key = random.subarray(0, 32);
    const ephemeral = random.subarray(32, 64);
    const nonce = random.subarray(64);
    const hash = commit(group, key);
    return encodeNote({
      type: 1,
      commit: hash,
      epk: nacl.scalarMult.base(ephemeral),
      wraps: list.members.map(({ chatKey }) =>
        wrap(ephemeral, chatKey, hash, key)
      ),
      sealed: seal({ type: 1, list }, group, account, key, nonce),
    });
  } finally {
    random.fill(0);
  }
}

interface Payment {
  receiver: string;
  note: string;
}

function assertCreationGroup(
  txns: readonly algosdk.Transaction[],
  payments: readonly Payment[],
  account: string,
  networkId: NetworkId
) {
  const genesis = algosdk.base64ToBytes(
    getNetworkConfig(networkId).genesisHash
  );
  if (
    txns.length !== payments.length ||
    !txns.every(
      (tx, i) =>
        tx.type === algosdk.TransactionType.pay &&
        tx.sender.toString() === account &&
        tx.payment?.receiver.toString() === payments[i].receiver &&
        tx.payment.amount === 0n &&
        tx.payment.closeRemainderTo === undefined &&
        tx.rekeyTo === undefined &&
        tx.lease === undefined &&
        sameBytes(tx.note, Buffer.from(payments[i].note)) &&
        sameBytes(tx.genesisHash, genesis)
    ) ||
    !isOneGroup(txns)
  )
    throw Error('The group transactions failed a check. Nothing was signed.');
}

export async function buildGroupCreation({
  account,
  name,
  threshold,
  members,
}: {
  account: string;
  name: string;
  threshold: number;
  members: readonly string[];
}): Promise<BuiltGroupCreation> {
  const networkId = messagingNetworkId();
  assertActiveNetwork(networkId);
  const accounts = members.slice();
  if (accounts.length < 2) throw Error('A group needs at least two members.');
  if (accounts.length > MAX_GROUP_MEMBERS)
    throw new GroupMemberError(accounts[MAX_GROUP_MEMBERS], 'limit');
  if (!accounts.includes(account)) throw Error('The creator must be a member.');
  if (
    !Number.isInteger(threshold) ||
    threshold < 1 ||
    threshold > accounts.length
  )
    throw Error('Invalid group threshold.');
  const nameBytes = new TextEncoder().encode(name).length;
  if (nameBytes > MAX_NAME_BYTES || !cleanGroupName(name))
    throw Error('Invalid group name.');
  for (const [i, address] of accounts.entries()) {
    if (accounts.indexOf(address) !== i)
      throw new GroupMemberError(address, 'duplicate-account');
  }

  const auth = await creatorSigner(account, networkId);
  const checked = await Promise.all(accounts.map(readMember));
  const signers = new Map<string, string>();
  for (const member of checked) {
    const other = signers.get(member.signer);
    if (other)
      throw new GroupMemberError(member.account, 'duplicate-signer', other);
    signers.set(member.signer, member.account);
    if (member.account === account && member.signer !== auth)
      throw new GroupMemberError(account, 'out-of-date');
  }
  const { group, members: ordered } = await findUnusedAddress(
    checked,
    threshold
  );
  const fee = await creationFee(account, networkId);
  const note = await createNote(account, group, {
    name,
    threshold,
    members: ordered,
  });
  assertActiveNetwork(networkId);

  const invite = encodeNote({ type: 3, group });
  const payments = [
    { receiver: group, note },
    ...accounts
      .filter((a) => a !== account)
      .map((receiver) => ({ receiver, note: invite })),
  ];
  const txns = settlePayments(
    account,
    auth,
    fee,
    payments.map(({ receiver, note }) => ({
      receiver,
      note: new TextEncoder().encode(note),
    }))
  );
  assertCreationGroup(txns, payments, account, networkId);
  const transactions = txns.map((tx) =>
    algosdk.bytesToBase64(algosdk.encodeUnsignedTransaction(tx))
  );
  registerWalletBuiltGroup(
    transactions,
    networkId,
    Date.now(),
    GROUP_REVIEW_TTL_MS
  );
  return {
    networkId,
    account,
    auth,
    transactions,
    group,
    fees: txns.reduce((total, tx) => total + tx.fee, 0n),
    lastValid: txns[0].lastValid,
  };
}
