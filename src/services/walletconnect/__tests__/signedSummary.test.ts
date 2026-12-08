import { Buffer } from 'buffer';
import {
  appCallTxn,
  assetTransferTxn,
  makeAccount,
  paymentTxn,
} from '@/__tests__/fixtures/algorand';
import { NetworkId } from '@/types/network';
import { buildSignedSummary } from '../signedSummary';

const owner = makeAccount('signed-summary-owner');
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const pay = paymentTxn(owner.addr, { amount: 5 });
const axfer = assetTransferTxn(owner.addr);
const appl = appCallTxn(owner.addr);
const net = NetworkId.VOI_MAINNET;

it('DEFECT ids come from the signed bytes and labels from their type', () => {
  const summary = buildSignedSummary({
    signed: [
      b64(pay.signTxn(owner.sk)),
      b64(axfer.signTxn(owner.sk)),
      b64(appl.signTxn(owner.sk)),
    ],
    reviewed: [
      { signs: true, amount: '0.000005 VOI' },
      { signs: true, amount: '0 base units of ASA #12345' },
      { signs: true },
    ],
    networkId: net,
  });
  expect(summary).toEqual({
    networkId: net,
    total: 3,
    entries: [
      { typeLabel: 'Payment', amount: '0.000005 VOI', txId: pay.txID() },
      {
        typeLabel: 'Asset transfer',
        amount: '0 base units of ASA #12345',
        txId: axfer.txID(),
      },
      { typeLabel: 'App call', txId: appl.txID() },
    ],
  });
});

it('DEFECT undecodable signed bytes list the entry with no id and never throw', () => {
  expect(() =>
    buildSignedSummary({
      signed: ['not a signed transaction', 'AAAA'],
      reviewed: [{ signs: true, amount: '1 VOI' }, { signs: true }],
      networkId: net,
    })
  ).not.toThrow();
  expect(
    buildSignedSummary({
      signed: ['not a signed transaction', 'AAAA'],
      reviewed: [{ signs: true, amount: '1 VOI' }, { signs: true }],
      networkId: net,
    }).entries
  ).toEqual([
    { typeLabel: 'Transaction', amount: '1 VOI', txId: null },
    { typeLabel: 'Transaction', txId: null },
  ]);
});

it.each([
  ['of another length', [{ signs: false, amount: '1 VOI' }]],
  ['missing', undefined],
  ['not a list', { 0: { signs: true } }],
])(
  'DEFECT a reviewed list %s lists no entry, since none is known to be signed here, and still counts them all',
  (_name, reviewed) => {
    // The second entry is a pre-signed passthrough the wallet did not sign.
    const pool = makeAccount('signed-summary-pool');
    const presigned = paymentTxn(pool.addr);
    const summary = buildSignedSummary({
      signed: [
        b64(pay.signTxn(owner.sk)),
        b64(presigned.signTxn(pool.sk)),
        null,
      ],
      reviewed,
      networkId: net,
    });
    expect(summary).toEqual({ networkId: net, total: 3, entries: [] });
  }
);

it('DEFECT entries the reviewed list marks as not signed here are counted, not listed', () => {
  const summary = buildSignedSummary({
    signed: [b64(pay.signTxn(owner.sk)), b64(axfer.signTxn(owner.sk)), null],
    reviewed: [{ signs: true }, { signs: false }, { signs: true }],
    networkId: net,
  });
  expect(summary.total).toBe(3);
  expect(summary.entries.map((e) => e.txId)).toEqual([pay.txID()]);
});

it.each([undefined, null, 'signed', {}, [42, { x: 1 }]])(
  'DEFECT malformed signed input %p yields a summary, never a throw',
  (signed) => {
    const summary = buildSignedSummary({
      signed,
      reviewed: undefined,
      networkId: net,
    });
    expect(summary.networkId).toBe(net);
    for (const entry of summary.entries) expect(entry.txId).toBeNull();
  }
);
