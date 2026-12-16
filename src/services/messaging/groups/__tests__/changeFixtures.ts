import algosdk from 'algosdk';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import { sha512_256 } from '@noble/hashes/sha2';
import {
  a,
  b,
  c,
  outsider,
  list,
  member,
  bytes,
  pair,
  chat,
  key,
  nonce,
  payment,
  envelope,
} from './fixtures';
import { group, params, pay, signatures } from './proposalFixtures';
import type { GroupList } from '../types';
import { decodePayment, indexedPayment } from '../../__tests__/signedPayment';
import nacl from 'tweetnacl';

export const smaller = { ...list, members: pair };
export const bigger = {
  ...list,
  members: [...list.members, member(outsider, 13)],
};
export const rotated = {
  ...list,
  members: [...pair, { ...member(outsider, 13), account: c.addr }],
};
export const threshold = { ...list, threshold: 1 };
const pk = (addr: string) => algosdk.decodeAddress(addr).publicKey;
export function rawList(roster: GroupList) {
  const name = utf8ToBytes(roster.name);
  return concatBytes(
    Uint8Array.of(name.length),
    name,
    Uint8Array.of(roster.threshold),
    ...roster.members.flatMap((m) => [pk(m.account), pk(m.signer), m.chatKey])
  );
}
export const hash = (roster: GroupList, address = group) =>
  sha512_256(
    concatBytes(utf8ToBytes('voi-grp-v1-list'), pk(address), rawList(roster))
  );
const metadata = (roster: GroupList) => ({
  version: 1,
  threshold: roster.threshold,
  addrs: roster.members.map((m) => m.signer),
});
export const addressOf = (roster: GroupList) =>
  algosdk.multisigAddress(metadata(roster)).toString();
export function changeTx(
  next = smaller,
  options: Parameters<typeof pay>[0] = {},
  address = group
) {
  let target;
  try {
    target = addressOf(next);
  } catch {
    target = a.addr;
  }
  return pay({
    sender: address,
    receiver: address,
    amount: 0,
    rekeyTo: target,
    lease: hash(next, address),
    ...options,
  });
}
export function malformed() {
  const extra = member(outsider, 13);
  const cases: [string, algosdk.Transaction, GroupList][] = [];
  function add(name: string, options: Parameters<typeof pay>[0]) {
    cases.push([name, changeTx(smaller, options), smaller]);
  }
  add('another sender', { sender: b.addr });
  add('another receiver', { receiver: b.addr });
  add('an amount', { amount: 1 });
  add('no rekey', { rekeyTo: undefined });
  add('the current signer', { rekeyTo: group });
  add('the wrong target', { rekeyTo: b.addr });
  add('the wrong lease', { lease: bytes(5) });
  add('no lease', { lease: undefined });
  add('a close-out', { closeRemainderTo: b.addr });
  add('a note', { note: bytes(5) });
  cases.push(['a group ID', algosdk.assignGroupID([changeTx()])[0], smaller]);
  add('a long window', { suggestedParams: { ...params, lastValid: 1021n } });
  add('a high fee', { suggestedParams: { ...params, fee: 2001n } });
  add('another genesis hash', {
    suggestedParams: { ...params, genesisHash: bytes(3) },
  });
  add('another genesis ID', {
    suggestedParams: { ...params, genesisID: 'other' },
  });
  const many = Array.from({ length: 14 }, (_, i) => {
    const account = algosdk.encodeAddress(
      nacl.sign.keyPair.fromSeed(bytes(i + 20)).publicKey
    );
    return { account, signer: account, chatKey: chat(i + 20).publicKey };
  });
  const rosters: Record<string, GroupList> = {
    'one member': { ...threshold, members: [pair[0]] },
    '17 members': { ...list, members: [...list.members, ...many] },
    'zero threshold': { ...smaller, threshold: 0 },
    'excess threshold': { ...smaller, threshold: 3 },
    'a repeated account': {
      ...list,
      members: [...pair, { ...extra, account: a.addr }],
    },
    'a repeated signer': {
      ...list,
      members: [...pair, { ...extra, signer: a.addr }],
    },
    'a weak signer': {
      ...list,
      members: [...pair, { ...extra, signer: algosdk.encodeAddress(bytes(0)) }],
    },
    'a weak chat key': {
      ...list,
      members: [...pair, { ...extra, chatKey: bytes(0) }],
    },
    'another name': { ...smaller, name: 'Other' },
    'only a chat key update': { ...smaller, members: [pair[0], member(b, 11)] },
    'only a signer update': {
      ...smaller,
      members: [pair[0], { ...pair[1], signer: extra.signer }],
    },
    'reordered members': { ...smaller, members: pair.slice().reverse() },
    'an addition before a staying member': {
      ...list,
      members: [extra, ...pair],
    },
  };
  for (const [name, roster] of Object.entries(rosters))
    cases.push([name, changeTx(roster), roster]);
  const tx = changeTx();
  const raw = tx.toByte();
  const noncanonical = concatBytes(
    Uint8Array.of(222, 0, raw[0] - 128),
    raw.slice(1)
  );
  tx.toByte = () => noncanonical;
  cases.push(['noncanonical bytes', tx, smaller]);
  return cases;
}

export function rekey(
  before = list,
  next = smaller,
  round = 30,
  address = group,
  tx = changeTx(next, {}, address)
) {
  const ms = metadata(before);
  let blob = algosdk.createMultisigTransaction(tx, ms);
  for (const signer of [a, b].slice(0, before.threshold))
    blob = algosdk.appendSignRawMultisigSignature(
      blob,
      ms,
      signer.addr,
      signatures([tx], signer)[0]
    ).blob;
  const { msig } = algosdk.decodeSignedTransaction(blob);
  return decodePayment({
    ...indexedPayment(blob, round, 2),
    'rekey-to': tx.rekeyTo?.toString(),
    lease: algosdk.bytesToBase64(tx.lease!),
    signature: {
      multisig: {
        version: 1,
        threshold: ms.threshold,
        subsignature: msig!.subsig.map((s) => ({
          'public-key': algosdk.bytesToBase64(s.pk),
          signature: s.s && algosdk.bytesToBase64(s.s),
        })),
      },
    },
  });
}
const pack = (v: Uint8Array) =>
  concatBytes(Uint8Array.of(v.length >> 8, v.length), v);
export function sealedNote(
  type: number,
  data: Uint8Array,
  round: number,
  roster = list,
  secret = key,
  sender = a,
  address = group,
  signer = sender,
  contextList = roster
) {
  const header = Uint8Array.of(type, 0, 0);
  const { commit, epk, wraps } = envelope(address, roster.members, secret);
  const digest = sha512_256(
    concatBytes(
      utf8ToBytes('voi-grp-v1-context'),
      header,
      pk(address),
      sender.pk,
      commit,
      ...(type === 11 ? [] : [hash(contextList, address)])
    )
  );
  const id =
    type === 11
      ? concatBytes(commit, epk, Uint8Array.of(wraps.length), ...wraps)
      : commit.slice(0, 16);
  return payment(
    'voi-grp:v1:' +
      algosdk.bytesToBase64(
        concatBytes(
          header,
          id,
          nonce,
          nacl.secretbox(concatBytes(digest, data), nonce, secret)
        )
      ),
    address,
    sender.addr,
    signer,
    round
  );
}
export function proposal(
  next = smaller,
  before = list,
  round = 26,
  secret = key,
  address = group,
  sender = a
) {
  const tx = changeTx(next, {}, address);
  return sealedNote(
    10,
    concatBytes(
      Uint8Array.of(1),
      pack(tx.toByte()),
      signatures([tx], sender)[0],
      pack(rawList(next)),
      Uint8Array.of(0)
    ),
    round,
    before,
    secret,
    sender,
    address
  );
}
export const firstKey = (
  next = smaller,
  round = 31,
  secret = bytes(17),
  address = group,
  signer = a
) => sealedNote(11, rawList(next), round, next, secret, a, address, signer);
