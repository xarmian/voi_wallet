/**
 * A staker's `sps` box, captured from Algorand mainnet for a public staker.
 * A box that exists with every slot empty is a staker who left every pool.
 */
import algosdk from 'algosdk';
import { decodeStakerPoolSet } from '../decode';
import { fixtureModel } from './fixtureFiles';

describe('staker pool set', () => {
  it('decodes the keys, skipping empty slots', () => {
    const box = fixtureModel(
      'stakerPoolSet.mainnet.json',
      algosdk.modelsv2.Box
    );
    expect(box.value.length).toBe(144);
    expect(decodeStakerPoolSet(box.value)).toEqual([
      { validatorId: 19n, poolId: 1n, poolAppId: 2715490944n },
    ]);
  });

  it('reads a box whose slots are all empty as no keys', () => {
    const box = fixtureModel(
      'stakerPoolSet.emptySlots.mainnet.json',
      algosdk.modelsv2.Box
    );
    expect(decodeStakerPoolSet(box.value)).toEqual([]);
  });

  it('reads every non-empty slot in order', () => {
    const value = new Uint8Array(144);
    const put = (slot: number, v: bigint, p: bigint, app: bigint) => {
      value.set(algosdk.bigIntToBytes(v, 8), slot * 24);
      value.set(algosdk.bigIntToBytes(p, 8), slot * 24 + 8);
      value.set(algosdk.bigIntToBytes(app, 8), slot * 24 + 16);
    };
    put(0, 5n, 2n, 500n);
    put(3, 7n, 1n, 700n);
    put(5, 5n, 1n, 501n);
    expect(decodeStakerPoolSet(value)).toEqual([
      { validatorId: 5n, poolId: 2n, poolAppId: 500n },
      { validatorId: 7n, poolId: 1n, poolAppId: 700n },
      { validatorId: 5n, poolId: 1n, poolAppId: 501n },
    ]);
  });

  it('throws on a value of the wrong length', () => {
    expect(() => decodeStakerPoolSet(new Uint8Array(143))).toThrow();
  });
});
