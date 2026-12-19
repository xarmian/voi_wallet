import algosdk from 'algosdk';
import nacl from 'tweetnacl';
import { encodeBase64 } from 'tweetnacl-util';
import { makeAccount, type TestAccount } from '@/__tests__/fixtures/algorand';
import { getNetworkConfig } from '@/services/network/config';
import { decodePayment, indexedPayment } from '../../__tests__/signedPayment';
import { messagingNetworkId } from '../../messagingNetwork';
import { groupAddress } from '../address';
import { encodeNote } from '../codec';
import { commit, seal, wrap } from '../groupKeys';
import { acceptCreate } from '../trust';
import type { GroupList, Member } from '../types';

export const bytes = (value: number, length = 32) =>
  new Uint8Array(length).fill(value);
function account(seed: number): TestAccount {
  const mnemonic = algosdk.mnemonicFromSeed(bytes(seed));
  const account = algosdk.mnemonicToSecretKey(mnemonic);
  return {
    mnemonic,
    account,
    addr: account.addr.toString(),
    pk: account.sk.slice(32),
    sk: account.sk,
  };
}
export const a = account(1),
  b = account(2),
  c = account(8),
  outsider = makeAccount('outsider');
export const key = bytes(5),
  ephemeral = bytes(6),
  nonce = bytes(7, 24);
export const chat = (seed: number) => {
  const secretKey = bytes(seed);
  const publicKey = nacl.scalarMult.base(secretKey);
  return { secretKey, publicKey, pk: encodeBase64(publicKey) };
};
export const ring = {
  accountAddress: b.addr,
  current: chat(4),
  previous: [],
  complete: true,
  revoked: false,
};
export function member(owner: TestAccount, seed: number): Member {
  return {
    account: owner.addr,
    signer: owner.addr,
    chatKey: chat(seed).publicKey,
  };
}
export const pair = [member(a, 3), member(b, 4)];
export const list: GroupList = {
  name: 'Trip fund',
  threshold: 2,
  members: [...pair, member(c, 9)],
};
export const auth = async (address: string) => address;
export const authMap = new Map(list.members.map((m) => [m.account, m.signer]));

export function payment(
  note: string,
  receiver: string,
  sender = a.addr,
  signer = a,
  round = 20,
  intra = 2,
  rekeyTo?: string
) {
  const network = getNetworkConfig(messagingNetworkId());
  const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver,
    amount: 0n,
    rekeyTo,
    note: new TextEncoder().encode(note),
    suggestedParams: {
      flatFee: true,
      fee: 1000n,
      minFee: 1000n,
      firstValid: round,
      lastValid: round + 200,
      genesisID: network.genesisId,
      genesisHash: algosdk.base64ToBytes(network.genesisHash),
    },
  });
  return decodePayment({
    ...indexedPayment(txn.signTxn(signer.sk), round, intra),
    'rekey-to': rekeyTo,
  });
}

export function envelope(
  group: string,
  members: Member[],
  groupKey = key,
  commitment = commit(group, groupKey),
  secret = ephemeral
) {
  return {
    commit: commitment,
    epk: nacl.scalarMult.base(secret),
    wraps: members.map((m) => wrap(secret, m.chatKey, commitment, groupKey)),
  };
}

export function creation(
  roster = list,
  group = groupAddress(
    roster.threshold,
    roster.members.map((m) => m.signer)
  ),
  sender = a.addr
) {
  const fields = {
    type: 1 as const,
    ...envelope(group, roster.members),
    sealed: seal({ type: 1, list: roster }, group, sender, key, nonce),
  };
  const invite = payment(encodeNote({ type: 3, group }), b.addr, sender);
  const candidate = (signer = a, intra = 2) =>
    payment(encodeNote(fields), group, sender, signer, 20, intra);
  return { group, fields, invite, candidate };
}

export async function created(roster = list) {
  const { invite, candidate } = creation(roster);
  const result = await acceptCreate({
    candidates: [candidate()],
    invite,
    ring,
  });
  if (result.kind !== 'opened') throw Error(JSON.stringify(result));
  return result;
}

export async function laterCreation(recipient = ring, round = 30, intra = 2) {
  const { group, fields } = creation({ ...list, name: 'Second trip' });
  const tx = payment(encodeNote(fields), group, a.addr, a, round, intra);
  const invite = payment(
    encodeNote({ type: 3, group }),
    recipient.accountAddress,
    a.addr,
    a,
    round
  );
  const create = await acceptCreate({
    candidates: [tx],
    invite,
    ring: recipient,
  });
  if (create.kind !== 'opened') throw Error('Later create rejected');
  return { create, tx, invite };
}

export function update(
  create: Awaited<ReturnType<typeof created>>,
  seed = 11,
  sender = a
) {
  const {
    note: { receiver: group },
    list: { members },
    listHash,
  } = create;
  const next = bytes(seed);
  const fields = {
    type: 2 as const,
    ...envelope(group, members, next, undefined, bytes(seed + 40)),
    sealed: seal(
      {
        type: 2,
        listHash,
        listId: listHash.slice(0, 16),
        keys: members.map((m) => m.chatKey),
      },
      group,
      sender.addr,
      next,
      nonce
    ),
  };
  return {
    fields,
    next,
    txn: (signer = sender, intra = 1) =>
      payment(encodeNote(fields), group, sender.addr, signer, 21, intra),
  };
}
