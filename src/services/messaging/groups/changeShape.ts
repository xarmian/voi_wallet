import algosdk from 'algosdk';
import { isSmallOrderPublicKey } from '@/utils/ed25519';
import { sameBytes } from '@/services/transactions/groupAssembly';
import { isWeakChatKey } from '../chatKeys';
import { groupAddress } from './address';
import { listBytes, listHash, parseList } from './groupKeys';
import type { GroupList, Member } from './types';

export interface ChangeView {
  kind: 'change';
  id: string;
  txn: algosdk.Transaction;
  txns: algosdk.Transaction[];
  list: GroupList;
  added: Member[];
  removed: Member[];
  updated: { before: Member; after: Member }[];
  threshold: [number, number];
  size: [number, number];
  fee: bigint;
  firstValid: bigint;
  lastValid: bigint;
}
interface Context {
  group: string;
  groupSigner: string;
  current: Uint8Array;
  genesisHash: Uint8Array;
  genesisID: string;
  minFee: bigint;
}
const unsupported = {
  kind: 'unsupported',
  reason: "This change can't be shown in this version.",
} as const;

export function listSigner({ threshold, members }: GroupList) {
  return groupAddress(
    threshold,
    members.map((m) => m.signer)
  );
}
export function validList(list: GroupList) {
  const { threshold, members } = list;
  return (
    Number.isInteger(threshold) &&
    threshold >= 1 &&
    threshold <= members.length &&
    members.length >= 2 &&
    members.length <= 16 &&
    new Set(members.map((m) => m.account)).size === members.length &&
    new Set(members.map((m) => m.signer)).size === members.length &&
    members.every((m) => {
      const { publicKey } = algosdk.decodeAddress(m.signer);
      return (
        !isSmallOrderPublicKey(publicKey) &&
        algosdk.couldBeCurvePoint(publicKey) &&
        !isWeakChatKey(m.chatKey)
      );
    })
  );
}

export function classifyChange(
  txnBytes: Uint8Array,
  listBytes: Uint8Array,
  ctx: Context
): ChangeView | typeof unsupported {
  try {
    const txn = algosdk.decodeUnsignedTransaction(txnBytes);
    const { payment, firstValid, lastValid, fee } = txn;
    if (
      txn.type !== 'pay' ||
      !payment ||
      txn.sender.toString() !== ctx.group ||
      payment.receiver.toString() !== ctx.group ||
      payment.amount !== 0n ||
      payment.closeRemainderTo ||
      !txn.rekeyTo ||
      txn.rekeyTo.toString() === ctx.groupSigner ||
      txn.note.length ||
      txn.group ||
      fee > 2n * ctx.minFee ||
      lastValid < firstValid ||
      lastValid - firstValid > 1000n ||
      txn.genesisID !== ctx.genesisID ||
      !sameBytes(txn.genesisHash, ctx.genesisHash) ||
      !sameBytes(txn.toByte(), txnBytes) ||
      !sameBytes(txn.lease, listHash(ctx.group, listBytes))
    )
      return unsupported;
    const list = parseList(listBytes),
      current = parseList(ctx.current);
    if (
      !list ||
      !current ||
      !validList(list) ||
      !validList(current) ||
      listSigner(current) !== ctx.groupSigner ||
      listSigner(list) !== txn.rekeyTo.toString() ||
      current.name !== list.name
    )
      return unsupported;
    const removed = current.members.filter(
      (m) => !list.members.some((n) => n.account === m.account)
    );
    const retained = current.members.filter((m) => !removed.includes(m));
    const updated: ChangeView['updated'] = [];
    for (const [i, before] of retained.entries()) {
      const after = list.members[i];
      if (
        before.account !== after.account ||
        (before.signer === after.signer) !==
          sameBytes(before.chatKey, after.chatKey)
      )
        return unsupported;
      if (before.signer !== after.signer) updated.push({ before, after });
    }
    return {
      kind: 'change',
      txn,
      txns: [txn],
      id: txn.txID(),
      list,
      added: list.members.slice(retained.length),
      removed,
      updated,
      threshold: [current.threshold, list.threshold],
      size: [current.members.length, list.members.length],
      fee,
      firstValid,
      lastValid,
    };
  } catch {
    return unsupported;
  }
}

export function buildChange(
  group: string,
  listInForce: GroupList,
  newList: GroupList,
  params: algosdk.SuggestedParams,
  window: { firstValid: bigint; lastValid: bigint }
) {
  const change = listBytes(newList);
  const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: group,
    receiver: group,
    amount: 0n,
    rekeyTo: listSigner(newList),
    lease: listHash(group, change),
    suggestedParams: {
      ...params,
      firstValid: window.firstValid,
      lastValid: window.lastValid,
    },
  });
  if (
    !params.genesisID ||
    !params.genesisHash ||
    classifyChange(txn.toByte(), change, {
      group,
      current: listBytes(listInForce),
      groupSigner: listSigner(listInForce),
      genesisID: params.genesisID,
      genesisHash: params.genesisHash,
      minFee: BigInt(params.minFee),
    }).kind !== 'change'
  )
    throw Error('Unsupported group change');
  return txn;
}
