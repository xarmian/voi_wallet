/**
 * The registry account's created apps carry every pool's global state. The
 * fixture is the mainnet registry account trimmed to two of its pools.
 */
import algosdk from 'algosdk';
import { decodePoolGlobalState } from '../decode';
import { poolStatesFromAccount } from '../reads';
import { fixtureModel } from './fixtureFiles';

const account = fixtureModel(
  'registryAccount.twoPools.mainnet.json',
  algosdk.modelsv2.Account
);

describe('pool global state', () => {
  it('decodes both pools from the registry account', () => {
    const states = poolStatesFromAccount(account);
    expect([...states.keys()].sort()).toEqual(['2714622967', '2715490944']);
    const pool = states.get('2714622967')!;
    expect(pool.creator).toBe(
      '5Y2WY2NT3XWORLDCN7XXS4IOKXWZHZ2EUWU7DUA65DYCRMLR5NK4KADA6Y'
    );
    expect(pool.state.creatorApp).toBe(2714516089n);
    expect(pool.state.validatorId).toBe(1n);
    expect(pool.state.poolId).toBe(1n);
    expect(typeof pool.state.staked).toBe('bigint');
    expect(typeof pool.state.lastPayout).toBe('bigint');
    expect(typeof pool.state.ewma).toBe('bigint');
    expect(typeof pool.state.roundsPerDay).toBe('bigint');
    expect(states.get('2715490944')!.state.validatorId).toBe(19n);
  });

  it('reads ewma from its 16 bytes and leaves missing keys undefined', () => {
    const key = (text: string) => new TextEncoder().encode(text);
    const ewma = new Uint8Array(16);
    ewma[15] = 0x10;
    ewma[7] = 0x01;
    const state = decodePoolGlobalState([
      { key: key('ewma'), value: { type: 1, bytes: ewma } },
      { key: key('poolId'), value: { type: 2, uint: 3n } },
    ]);
    expect(state.ewma).toBe((1n << 64n) + 16n);
    expect(state.poolId).toBe(3n);
    expect(state.validatorId).toBeUndefined();
  });
});
