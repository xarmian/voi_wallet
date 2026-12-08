/**
 * The in-process registration of groups the wallet built itself. Only bytes
 * registered here may sign with the wallet's own fees (Falcon included); the
 * registration is keyed by the exact bytes and network, lives in memory only,
 * is consumed once and expires.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import algosdk from 'algosdk';
import {
  WALLET_BUILT_GROUP_TTL_MS,
  clearWalletBuiltGroups,
  consumeWalletBuiltGroup,
  falconSlotsBelowFloor,
  isLapsedWalletBuiltGroup,
  isWalletBuiltGroup,
  registerWalletBuiltGroup,
  releaseWalletBuiltGroup,
} from '../walletBuiltGroups';
import { runWipeResets } from '@/services/wipe/gate';

const GH = new Uint8Array(32).fill(7);
const A = algosdk.encodeAddress(new Uint8Array(32).fill(1));

function pay(fee: bigint, amount = 1n) {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: A,
    receiver: A,
    amount,
    suggestedParams: {
      flatFee: true,
      fee,
      minFee: 1000n,
      firstValid: 1n,
      lastValid: 1001n,
      genesisID: 'test',
      genesisHash: GH,
    },
  });
}
const b64 = (t: algosdk.Transaction) =>
  Buffer.from(algosdk.encodeUnsignedTransaction(t)).toString('base64');

const group = [b64(pay(3000n)), b64(pay(1000n, 2n))];

beforeEach(() => clearWalletBuiltGroups());

describe('wallet-built group registration', () => {
  it('a registered group is recognised on its network only', () => {
    registerWalletBuiltGroup(group, 'algorand-mainnet');
    expect(isWalletBuiltGroup(group, 'algorand-mainnet')).toBe(true);
    expect(isWalletBuiltGroup(group, 'algorand-testnet')).toBe(false);
  });

  it('unregistered bytes are not recognised', () => {
    expect(isWalletBuiltGroup(group, 'algorand-mainnet')).toBe(false);
    expect(consumeWalletBuiltGroup(group, 'algorand-mainnet')).toBe(false);
  });

  it('altered bytes, a reordered or a shortened group are not recognised', () => {
    registerWalletBuiltGroup(group, 'algorand-mainnet');
    expect(
      isWalletBuiltGroup([b64(pay(3001n)), group[1]], 'algorand-mainnet')
    ).toBe(false);
    expect(isWalletBuiltGroup([group[1], group[0]], 'algorand-mainnet')).toBe(
      false
    );
    expect(isWalletBuiltGroup([group[0]], 'algorand-mainnet')).toBe(false);
    // A boundary moved between entries is a different group.
    const joined = Buffer.concat(group.map((g) => Buffer.from(g, 'base64')));
    expect(
      isWalletBuiltGroup([joined.toString('base64')], 'algorand-mainnet')
    ).toBe(false);
  });

  it('is single use: consuming succeeds once', () => {
    registerWalletBuiltGroup(group, 'algorand-mainnet');
    expect(consumeWalletBuiltGroup(group, 'algorand-mainnet')).toBe(true);
    expect(consumeWalletBuiltGroup(group, 'algorand-mainnet')).toBe(false);
    expect(isWalletBuiltGroup(group, 'algorand-mainnet')).toBe(false);
  });

  it('expires', () => {
    const now = 1_000_000;
    registerWalletBuiltGroup(group, 'algorand-mainnet', now);
    expect(
      isWalletBuiltGroup(
        group,
        'algorand-mainnet',
        now + WALLET_BUILT_GROUP_TTL_MS - 1
      )
    ).toBe(true);
    expect(
      consumeWalletBuiltGroup(
        group,
        'algorand-mainnet',
        now + WALLET_BUILT_GROUP_TTL_MS
      )
    ).toBe(false);
  });

  it('a released or cleared registration is gone', () => {
    registerWalletBuiltGroup(group, 'algorand-mainnet');
    releaseWalletBuiltGroup(group, 'algorand-mainnet');
    expect(isWalletBuiltGroup(group, 'algorand-mainnet')).toBe(false);
    registerWalletBuiltGroup(group, 'algorand-mainnet');
    clearWalletBuiltGroups();
    expect(isWalletBuiltGroup(group, 'algorand-mainnet')).toBe(false);
  });

  it('a wipe clears it', () => {
    registerWalletBuiltGroup(group, 'algorand-mainnet');
    runWipeResets();
    expect(isWalletBuiltGroup(group, 'algorand-mainnet')).toBe(false);
  });
});

describe('a lapsed registration', () => {
  it('is told apart from bytes never registered once used', () => {
    expect(isLapsedWalletBuiltGroup(group, 'algorand-mainnet')).toBe(false);
    registerWalletBuiltGroup(group, 'algorand-mainnet');
    expect(isLapsedWalletBuiltGroup(group, 'algorand-mainnet')).toBe(false);
    expect(consumeWalletBuiltGroup(group, 'algorand-mainnet')).toBe(true);
    expect(isLapsedWalletBuiltGroup(group, 'algorand-mainnet')).toBe(true);
    // Only for these bytes on this network.
    expect(isLapsedWalletBuiltGroup(group, 'algorand-testnet')).toBe(false);
    expect(
      isLapsedWalletBuiltGroup([b64(pay(3001n)), group[1]], 'algorand-mainnet')
    ).toBe(false);
  });

  it('once expired, or released while live', () => {
    const now = 1_000_000;
    registerWalletBuiltGroup(group, 'algorand-mainnet', now);
    expect(
      consumeWalletBuiltGroup(
        group,
        'algorand-mainnet',
        now + WALLET_BUILT_GROUP_TTL_MS
      )
    ).toBe(false);
    expect(isLapsedWalletBuiltGroup(group, 'algorand-mainnet')).toBe(true);

    const other = [b64(pay(4000n))];
    registerWalletBuiltGroup(other, 'algorand-mainnet');
    releaseWalletBuiltGroup(other, 'algorand-mainnet');
    expect(isLapsedWalletBuiltGroup(other, 'algorand-mainnet')).toBe(true);
  });

  it('a release of bytes never registered marks nothing', () => {
    releaseWalletBuiltGroup(group, 'algorand-mainnet');
    expect(isLapsedWalletBuiltGroup(group, 'algorand-mainnet')).toBe(false);
  });

  it('registering the bytes again makes them live, and a clear forgets', () => {
    registerWalletBuiltGroup(group, 'algorand-mainnet');
    consumeWalletBuiltGroup(group, 'algorand-mainnet');
    registerWalletBuiltGroup(group, 'algorand-mainnet');
    expect(isLapsedWalletBuiltGroup(group, 'algorand-mainnet')).toBe(false);
    expect(isWalletBuiltGroup(group, 'algorand-mainnet')).toBe(true);
    consumeWalletBuiltGroup(group, 'algorand-mainnet');
    clearWalletBuiltGroups();
    expect(isLapsedWalletBuiltGroup(group, 'algorand-mainnet')).toBe(false);
  });
});

describe('falconSlotsBelowFloor', () => {
  const quote = { minFee: 1000n, perByte: 0n };
  it('lists the Falcon slots below the floor', () => {
    const txns = [pay(2999n), pay(3000n), pay(1000n)];
    expect(falconSlotsBelowFloor(txns, [true, true, false], quote)).toEqual([
      0,
    ]);
  });
  it('an unreadable Falcon slot blocks', () => {
    expect(falconSlotsBelowFloor([undefined], [true], quote)).toEqual([0]);
  });
});
