import algosdk from 'algosdk';
import { isOneGroup, sameBytes } from '@/services/transactions/groupAssembly';
import {
  detectTransactionDangers,
  hasAnyDanger,
} from '@/utils/transactionDangers';

interface Context {
  group: string;
  genesisID: string;
  genesisHash: Uint8Array;
  minFee: bigint;
}
export interface ProposalView {
  kind: 'pay' | 'asset' | 'optIn' | 'arc200';
  id: string;
  txns: algosdk.Transaction[];
  amount: bigint;
  assetId?: number;
  contractId?: number;
  receiver: string;
  fees: bigint;
  firstValid: bigint;
  lastValid: bigint;
}
const selector = algosdk.ABIMethod.fromSignature(
  'arc200_transfer(address,uint256)bool'
).getSelector();
const unsupported = {
  kind: 'unsupported',
  reason: "This proposal can't be shown in this version.",
} as const;

function transfer(app: algosdk.Transaction['applicationCall']) {
  if (
    !app ||
    app.appIndex <= 0n ||
    app.appIndex > Number.MAX_SAFE_INTEGER ||
    app.onComplete !== algosdk.OnApplicationComplete.NoOpOC ||
    app.accounts.length ||
    app.foreignApps.length ||
    app.foreignAssets.length ||
    app.access.length ||
    app.boxes.some(
      (box) => box.appIndex !== app.appIndex && box.appIndex !== 0n
    ) ||
    app.numLocalInts ||
    app.numGlobalInts ||
    app.numLocalByteSlices ||
    app.numGlobalByteSlices ||
    app.extraPages ||
    app.approvalProgram.length ||
    app.clearProgram.length ||
    app.rejectVersion ||
    app.appArgs.length !== 3
  )
    return;
  const [method, address, value] = app.appArgs;
  if (
    !sameBytes(method, selector) ||
    address.length !== 32 ||
    value.length !== 32
  )
    return;
  const amount = algosdk.ABIType.from('uint256').decode(value) as bigint;
  return {
    amount,
    receiver: algosdk.encodeAddress(address),
    contractId: Number(app.appIndex),
  };
}

export function classifyProposal(
  raw: readonly (Uint8Array | algosdk.Transaction)[],
  ctx: Context
): ProposalView | typeof unsupported {
  try {
    if (raw.length !== 1 && raw.length !== 2) return unsupported;
    const bytes = raw.map((t) => (t instanceof Uint8Array ? t : t.toByte()));
    const txns = bytes.map((b) => algosdk.decodeUnsignedTransaction(b));
    const [first, second] = txns;
    let fees = 0n,
      firstValid = first.firstValid,
      lastValid = first.lastValid;
    for (const [i, t] of txns.entries()) {
      const danger = hasAnyDanger(detectTransactionDangers(t));
      if (
        t.sender.toString() !== ctx.group ||
        t.genesisID !== ctx.genesisID ||
        !sameBytes(t.genesisHash, ctx.genesisHash) ||
        t.lastValid < t.firstValid ||
        t.lastValid - t.firstValid > 1000n ||
        t.rekeyTo ||
        t.payment?.closeRemainderTo ||
        t.assetTransfer?.closeRemainderTo ||
        t.lease ||
        t.note.length ||
        t.fee > 2n * ctx.minFee ||
        !sameBytes(t.toByte(), bytes[i]) ||
        danger
      )
        return unsupported;
      fees += t.fee;
      if (t.firstValid > firstValid) firstValid = t.firstValid;
      if (t.lastValid < lastValid) lastValid = t.lastValid;
    }
    if (
      firstValid > lastValid ||
      ((second || first.group) && !isOneGroup(txns))
    )
      return unsupported;
    const common = { id: first.txID(), txns, firstValid, lastValid, fees };
    const pay = first.payment;
    if (!second && pay) {
      const receiver = pay.receiver.toString();
      if (pay.amount <= 0n || receiver === ctx.group) return unsupported;
      return { ...common, kind: 'pay', amount: pay.amount, receiver };
    }
    const asset = first.assetTransfer;
    if (!second && asset) {
      const receiver = asset.receiver.toString();
      if (
        asset.assetSender ||
        asset.assetIndex <= 0n ||
        asset.assetIndex > Number.MAX_SAFE_INTEGER ||
        (asset.amount === 0n) !== (receiver === ctx.group)
      )
        return unsupported;
      return {
        ...common,
        kind: asset.amount === 0n ? 'optIn' : 'asset',
        amount: asset.amount,
        receiver,
        assetId: Number(asset.assetIndex),
      };
    }
    const arc = transfer((second ?? first).applicationCall);
    if (
      !arc ||
      (second &&
        (!pay ||
          pay.amount !== 28500n ||
          pay.receiver.toString() !==
            algosdk.getApplicationAddress(arc.contractId).toString()))
    )
      return unsupported;
    return { ...common, kind: 'arc200', ...arc };
  } catch {
    return unsupported;
  }
}
