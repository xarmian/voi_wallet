/**
 * The post-quantum fee planner for a dApp request: which fees it raises,
 * when it regroups, and when it refuses. Pure: real algosdk transactions on
 * the Voi genesis, no network and no key manager.
 */
jest.mock('@/services/secure/keyManager', () => ({ SecureKeyManager: {} }));

import algosdk from 'algosdk';
import { NETWORK_CONFIGURATIONS } from '@/services/network/config';
import { NetworkId } from '@/types/network';
import type { WalletTransaction } from '@/services/walletconnect/types';
import { applyFalconPerByteFee, surchargeOf, type FeeQuote } from '../pqFees';
import { planPostQuantumFees, type FeePlanSlot } from '../pqGroupFees';

const VOI = NETWORK_CONFIGURATIONS[NetworkId.VOI_MAINNET];
const VOI_GH = new Uint8Array(Buffer.from(VOI.genesisHash, 'base64'));

const address = (seed: number) =>
  algosdk.encodeAddress(new Uint8Array(32).fill(seed));
const F = address(41);
const F2 = address(42);
const E = address(43);
const X = address(44);

const FLAT: FeeQuote = { minFee: 1000n, perByte: 0n };

function pay(sender: string, fee: number | bigint, note?: string) {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver: sender,
    amount: 1,
    note: note ? new Uint8Array(Buffer.from(note)) : undefined,
    suggestedParams: {
      flatFee: true,
      fee,
      minFee: 1000,
      firstValid: 1,
      lastValid: 1001,
      genesisID: VOI.genesisId,
      genesisHash: VOI_GH,
    },
  });
}

const b64 = (t: algosdk.Transaction) =>
  Buffer.from(algosdk.encodeUnsignedTransaction(t)).toString('base64');
const entry = (t: algosdk.Transaction): WalletTransaction => ({ txn: b64(t) });
const decode = (e: WalletTransaction) =>
  algosdk.decodeUnsignedTransaction(Buffer.from(e.txn, 'base64'));

const SIGN_F: FeePlanSlot = { signs: true, falcon: true };
const SIGN_E: FeePlanSlot = { signs: true, falcon: false };
const OTHER: FeePlanSlot = { signs: false, falcon: false };

/** The transaction's bytes with its fee and group cleared. */
function withoutFeeAndGroup(t: algosdk.Transaction): string {
  const c = algosdk.decodeUnsignedTransaction(
    algosdk.encodeUnsignedTransaction(t)
  );
  c.fee = 0n;
  c.group = undefined;
  return Buffer.from(algosdk.encodeUnsignedTransaction(c)).toString('hex');
}

function groupIdOf(txns: algosdk.Transaction[]): string {
  const copies = txns.map((t) => {
    const c = algosdk.decodeUnsignedTransaction(
      algosdk.encodeUnsignedTransaction(t)
    );
    c.group = undefined;
    return c;
  });
  return Buffer.from(algosdk.computeGroupID(copies)).toString('hex');
}

const hex = (b: Uint8Array | undefined) =>
  b ? Buffer.from(b).toString('hex') : undefined;

describe('planPostQuantumFees', () => {
  it('ed25519 only → unchanged, null quote accepted', () => {
    expect(
      planPostQuantumFees({
        transactions: [entry(pay(E, 1000))],
        slots: [SIGN_E],
        quote: null,
      })
    ).toEqual({ kind: 'unchanged' });
  });

  it('falcon fee already 3000 → adjusted to 5000', () => {
    const plan = planPostQuantumFees({
      transactions: [entry(pay(F, 3000))],
      slots: [SIGN_F],
      quote: FLAT,
    });
    if (plan.kind !== 'adjusted') throw new Error(`got ${plan.kind}`);
    expect(decode(plan.transactions[0]).fee).toBe(5000n);
    expect(plan.adjustments).toEqual([
      { index: 0, requestedFee: 3000n, adjustedFee: 5000n },
    ]);
  });

  it('single ungrouped falcon fee 1000 → 3000, no grp added', () => {
    const plan = planPostQuantumFees({
      transactions: [entry(pay(F, 1000))],
      slots: [SIGN_F],
      quote: FLAT,
    });
    if (plan.kind !== 'adjusted') throw new Error(`got ${plan.kind}`);
    const out = decode(plan.transactions[0]);
    expect(out.fee).toBe(3000n);
    expect(out.group).toBeUndefined();
    expect(plan.adjustments).toEqual([
      { index: 0, requestedFee: 1000n, adjustedFee: 3000n },
    ]);
    expect(plan.regrouped).toEqual([]);
  });

  it('[F 1000, E 1000] grouped, both sign → F 3000, E 1000; both grp = computeGroupID(clones without grp) ≠ original; bytes equal with fee=0,group=undefined', () => {
    const original = algosdk.assignGroupID([pay(F, 1000), pay(E, 1000)]);
    const originalGroup = hex(original[0].group);
    const entries = original.map(entry);
    const plan = planPostQuantumFees({
      transactions: entries,
      slots: [SIGN_F, SIGN_E],
      quote: FLAT,
    });
    if (plan.kind !== 'adjusted') throw new Error(`got ${plan.kind}`);
    const out = plan.transactions.map(decode);
    expect(out.map((t) => t.fee)).toEqual([3000n, 1000n]);
    const group = groupIdOf(out);
    expect(hex(out[0].group)).toBe(group);
    expect(hex(out[1].group)).toBe(group);
    expect(group).not.toBe(originalGroup);
    expect(out.map(withoutFeeAndGroup)).toEqual(
      original.map(withoutFeeAndGroup)
    );
    expect(plan.regrouped).toEqual([0, 1]);
    expect(plan.adjustments).toEqual([
      { index: 0, requestedFee: 1000n, adjustedFee: 3000n },
    ]);
  });

  it("F 5000 → 7000; an ed25519 member's fee 0 stays 0", () => {
    const original = algosdk.assignGroupID([
      pay(F, 5000),
      pay(F2, 1000),
      pay(E, 0),
    ]);
    const plan = planPostQuantumFees({
      transactions: original.map(entry),
      slots: [SIGN_F, SIGN_F, SIGN_E],
      quote: FLAT,
    });
    if (plan.kind !== 'adjusted') throw new Error(`got ${plan.kind}`);
    expect(plan.transactions.map(decode).map((t) => t.fee)).toEqual([
      7000n,
      3000n,
      0n,
    ]);
    expect(plan.adjustments.map((a) => a.index)).toEqual([0, 1]);
    expect(plan.regrouped).toEqual([0, 1, 2]);
  });

  it('both fees pooled on the Falcon slot: [E 0, F 2000] grouped, both ours → F 4000, E 0, regrouped', () => {
    const original = algosdk.assignGroupID([pay(E, 0), pay(F, 2000)]);
    const plan = planPostQuantumFees({
      transactions: original.map(entry),
      slots: [SIGN_E, SIGN_F],
      quote: FLAT,
    });
    if (plan.kind !== 'adjusted') throw new Error(`got ${plan.kind}`);
    const out = plan.transactions.map(decode);
    expect(out.map((t) => t.fee)).toEqual([0n, 4000n]);
    expect(plan.adjustments).toEqual([
      { index: 1, requestedFee: 2000n, adjustedFee: 4000n },
    ]);
    expect(plan.regrouped).toEqual([0, 1]);
    expect(hex(out[0].group)).toBe(groupIdOf(out));
    expect(hex(out[0].group)).not.toBe(hex(original[0].group));
  });

  it('Falcon app call paying one inner fee: appl fee 2000 alone → 4000', () => {
    const call = algosdk.makeApplicationNoOpTxnFromObject({
      sender: F,
      appIndex: 1234,
      suggestedParams: {
        flatFee: true,
        fee: 2000,
        minFee: 1000,
        firstValid: 1,
        lastValid: 1001,
        genesisID: VOI.genesisId,
        genesisHash: VOI_GH,
      },
    });
    const plan = planPostQuantumFees({
      transactions: [entry(call)],
      slots: [SIGN_F],
      quote: FLAT,
    });
    if (plan.kind !== 'adjusted') throw new Error(`got ${plan.kind}`);
    expect(decode(plan.transactions[0]).fee).toBe(4000n);
    expect(plan.regrouped).toEqual([]);
  });

  it('parity with the in-app composition: with perByte > 0 and a dApp fee ≥ minFee, the planned fee equals fee + surchargeOf then applyFalconPerByteFee', () => {
    const quote: FeeQuote = { minFee: 1000n, perByte: 10n };
    const fee = { scheme: 'falcon' as const, quote, params: {} as never };
    for (const dappFee of [1000, 5000, 60000]) {
      const original = pay(F, dappFee);
      const plan = planPostQuantumFees({
        transactions: [entry(original)],
        slots: [SIGN_F],
        quote,
      });
      if (plan.kind !== 'adjusted') throw new Error(`got ${plan.kind}`);
      const inApp = algosdk.decodeUnsignedTransaction(
        algosdk.encodeUnsignedTransaction(original)
      );
      inApp.fee = inApp.fee + surchargeOf(fee);
      applyFalconPerByteFee(inApp, fee);
      expect(decode(plan.transactions[0]).fee).toBe(inApp.fee);
    }
  });

  it('a Falcon slot at 3000 in a group with a non-signing member → unchanged, same objects', () => {
    const original = algosdk.assignGroupID([pay(F, 3000), pay(X, 1000)]);
    const entries = original.map(entry);
    const before = [...entries];
    const beforeTxns = entries.map((e) => e.txn);
    const plan = planPostQuantumFees({
      transactions: entries,
      slots: [SIGN_F, OTHER],
      quote: FLAT,
    });
    expect(plan).toEqual({ kind: 'unchanged' });
    expect(entries).toHaveLength(before.length);
    entries.forEach((e, i) => {
      expect(e).toBe(before[i]);
      expect(e.txn).toBe(beforeTxns[i]);
    });
  });

  it('overflow: dApp fee near uint64 max → blocked fee-overflow', () => {
    const plan = planPostQuantumFees({
      transactions: [entry(pay(F, 0xffff_ffff_ffff_ffffn - 1000n))],
      slots: [SIGN_F],
      quote: FLAT,
    });
    expect(plan).toEqual({
      kind: 'blocked',
      reason: 'fee-overflow',
      slots: [0],
    });
  });

  it('non-sign member → blocked other-signer; no transactions', () => {
    const original = algosdk.assignGroupID([pay(F, 1000), pay(X, 1000)]);
    const plan = planPostQuantumFees({
      transactions: original.map(entry),
      slots: [SIGN_F, OTHER],
      quote: FLAT,
    });
    expect(plan).toEqual({
      kind: 'blocked',
      reason: 'other-signer',
      slots: [0],
    });
    expect(plan).not.toHaveProperty('transactions');
  });

  describe('a pre-signed entry is never signed here', () => {
    const owner = algosdk.generateAccount();
    const preSignedGroup = (falconFee: number) => {
      const [own, falcon] = algosdk.assignGroupID([
        pay(owner.addr.toString(), 1000),
        pay(F, falconFee),
      ]);
      const preSigned: WalletTransaction = {
        txn: Buffer.from(own.signTxn(owner.sk)).toString('base64'),
      };
      return [preSigned, entry(falcon)];
    };

    it('its slot marked as signed here → blocked other-signer, nothing rewritten', () => {
      const entries = preSignedGroup(1000);
      const before = entries.map((e) => e.txn);
      const plan = planPostQuantumFees({
        transactions: entries,
        slots: [SIGN_E, SIGN_F],
        quote: FLAT,
      });
      expect(plan).toEqual({
        kind: 'blocked',
        reason: 'other-signer',
        slots: [1],
      });
      expect(entries.map((e) => e.txn)).toEqual(before);
    });

    it('the Falcon fee already at its floor → unchanged', () => {
      const plan = planPostQuantumFees({
        transactions: preSignedGroup(3000),
        slots: [SIGN_E, SIGN_F],
        quote: FLAT,
      });
      expect(plan).toEqual({ kind: 'unchanged' });
    });
  });

  it('grp not verifying (member missing) → blocked incomplete-group', () => {
    const original = algosdk.assignGroupID([
      pay(F, 1000),
      pay(E, 1000),
      pay(X, 1000),
    ]);
    const plan = planPostQuantumFees({
      transactions: original.slice(0, 2).map(entry),
      slots: [SIGN_F, SIGN_E],
      quote: FLAT,
    });
    expect(plan).toEqual({
      kind: 'blocked',
      reason: 'incomplete-group',
      slots: [0],
    });
  });

  it('undecodable slot → blocked unreadable', () => {
    const plan = planPostQuantumFees({
      transactions: [
        entry(pay(F, 1000)),
        { txn: Buffer.from([1, 2, 3, 4]).toString('base64') },
      ],
      slots: [SIGN_F, OTHER],
      quote: FLAT,
    });
    expect(plan).toEqual({ kind: 'blocked', reason: 'unreadable', slots: [0] });
  });

  it('perByte 10 → fee equals applyFalconPerByteFee on the same txn', () => {
    const quote: FeeQuote = { minFee: 1000n, perByte: 10n };
    const original = pay(F, 1000);
    const plan = planPostQuantumFees({
      transactions: [entry(original)],
      slots: [SIGN_F],
      quote,
    });
    if (plan.kind !== 'adjusted') throw new Error(`got ${plan.kind}`);
    const expected = algosdk.decodeUnsignedTransaction(
      algosdk.encodeUnsignedTransaction(original)
    );
    applyFalconPerByteFee(expected, {
      scheme: 'falcon',
      quote,
      params: {} as algosdk.SuggestedParams,
    });
    expect(expected.fee).toBeGreaterThan(3000n);
    expect(decode(plan.transactions[0]).fee).toBe(expected.fee);
  });

  it('huge perByte → blocked fee-overflow', () => {
    const plan = planPostQuantumFees({
      transactions: [entry(pay(F, 1000))],
      slots: [SIGN_F],
      quote: { minFee: 1000n, perByte: 2n ** 60n },
    });
    expect(plan).toEqual({
      kind: 'blocked',
      reason: 'fee-overflow',
      slots: [0],
    });
  });

  it('signers/authAddr/message preserved', () => {
    const plan = planPostQuantumFees({
      transactions: [
        { txn: b64(pay(F, 1000)), signers: [F], authAddr: F, message: 'hi' },
      ],
      slots: [SIGN_F],
      quote: FLAT,
    });
    if (plan.kind !== 'adjusted') throw new Error(`got ${plan.kind}`);
    expect(plan.transactions[0]).toMatchObject({
      signers: [F],
      authAddr: F,
      message: 'hi',
    });
  });

  it("two groups, one needs a raise → other group's entries are the same objects", () => {
    const first = algosdk.assignGroupID([pay(E, 1000), pay(E, 1000, 'b')]);
    const second = algosdk.assignGroupID([pay(F, 1000), pay(E, 1000, 'c')]);
    const entries = [...first, ...second].map(entry);
    const plan = planPostQuantumFees({
      transactions: entries,
      slots: [SIGN_E, SIGN_E, SIGN_F, SIGN_E],
      quote: FLAT,
    });
    if (plan.kind !== 'adjusted') throw new Error(`got ${plan.kind}`);
    expect(plan.transactions[0]).toBe(entries[0]);
    expect(plan.transactions[1]).toBe(entries[1]);
    expect(plan.transactions[2]).not.toBe(entries[2]);
    expect(plan.regrouped).toEqual([2, 3]);
  });
});
