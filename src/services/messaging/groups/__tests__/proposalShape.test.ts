import { classifyProposal } from '../proposalShape';
import algosdk from 'algosdk';
import { a, b, bytes } from './fixtures';
import {
  args,
  call,
  ctx,
  funded,
  group,
  params,
  pay,
} from './proposalFixtures';

const asset = (
  options: Partial<
    Parameters<
      typeof algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject
    >[0]
  > = {}
) =>
  algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({
    sender: group,
    receiver: b.addr,
    assetIndex: 7,
    amount: 8,
    suggestedParams: params,
    ...options,
  });
it.each([
  ['pay', [pay()], 123456789n, b.addr],
  ['asset', [asset()], 8n, b.addr],
  ['optIn', [asset({ receiver: group, amount: 0 })], 0n, group],
  ['arc200', [call()], 1n << 132n, b.addr],
  ['arc200', funded(), 1n << 132n, b.addr],
] as const)('decodes %s payment %#', async (kind, txns, amount, receiver) => {
  expect(
    classifyProposal(
      txns.map((t) => t.toByte()),
      ctx
    )
  ).toMatchObject({
    kind,
    id: txns[0].txID(),
    amount,
    receiver,
    fees: BigInt(txns.length) * 1000n,
    firstValid: 20n,
    lastValid: 1020n,
  });
});
const wrong = funded();
wrong[1].group = bytes(2);
const originals = pay().toByte();
const noncanonical = Uint8Array.of(
  0xde,
  0,
  originals[0] & 15,
  ...originals.slice(1)
);
it.each<[string, (algosdk.Transaction | Uint8Array)[]]>([
  ['rekey', [pay({ rekeyTo: a.addr })]],
  ['close', [pay({ closeRemainderTo: a.addr })]],
  ['asset close', [asset({ closeRemainderTo: a.addr })]],
  ['clawback', [asset({ assetSender: a.addr })]],
  ['lease', [pay({ lease: bytes(1) })]],
  ['note', [pay({ note: bytes(1) })]],
  [
    'another genesis hash',
    [pay({ suggestedParams: { ...params, genesisHash: bytes(8) } })],
  ],
  [
    'another genesis ID',
    [pay({ suggestedParams: { ...params, genesisID: 'other' } })],
  ],
  ['long window', [pay({ suggestedParams: { ...params, lastValid: 1021 } })]],
  ['high fee', [pay({ suggestedParams: { ...params, fee: 2001 } })]],
  ['another sender', [pay({ sender: a.addr })]],
  ['self payment', [pay({ receiver: group })]],
  ['zero payment', [pay({ amount: 0 })]],
  ['zero transfer', [asset({ amount: 0 })]],
  ['extra argument', [call({ appArgs: [...args, bytes(1)] })]],
  ['foreign app', [call({ foreignApps: [8] })]],
  ['foreign account', [call({ accounts: [a.addr] })]],
  ['foreign asset', [call({ foreignAssets: [7] })]],
  ['wrong selector', [call({ appArgs: [bytes(1, 4), ...args.slice(1)] })]],
  ['wrong group ID', wrong],
  ['wrong storage amount', funded(28501)],
  ['wrong storage receiver', funded(28500, a.addr)],
  ['noncanonical encoding', [noncanonical]],
])('refuses %s', async (_, txns) => {
  expect(
    classifyProposal(
      txns.map((t) => (t instanceof Uint8Array ? t : t.toByte())),
      ctx
    ).kind
  ).toBe('unsupported');
});
