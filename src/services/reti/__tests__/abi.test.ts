/**
 * The fixed signatures and selectors match what the contracts' ARC-56 specs
 * define: method selectors from algosdk, event selectors recomputed as the
 * first four bytes of sha512/256 of the event signature.
 */
import { sha512_256 } from '@noble/hashes/sha512';
import {
  METHODS,
  STAKE_ADDED_SELECTOR_HEX,
  STAKE_REMOVED_SELECTOR_HEX,
  bytesToHex,
} from '../abi';

const eventSelector = (signature: string) =>
  bytesToHex(sha512_256(new TextEncoder().encode(signature)).slice(0, 4));

describe('Réti ABI', () => {
  it('has the method selectors of the deployed contracts', () => {
    const selectors = Object.fromEntries(
      Object.entries(METHODS).map(([name, method]) => [
        name,
        bytesToHex(method.getSelector()),
      ])
    );
    expect(selectors).toEqual({
      gas: '3172ca9d',
      getMbrAmounts: '8a87142d',
      getProtocolConstraints: 'd1366cc3',
      addStake: 'bf5259d0',
      removeStake: '421b5abe',
      getStakerInfo: '5cfbb057',
      claimTokens: 'f5892d56',
    });
  });

  it('has the event selectors of the deployed registry', () => {
    expect(
      eventSelector('retiOP_stakeAdded(uint64,uint16,uint64,address,uint64)')
    ).toBe(STAKE_ADDED_SELECTOR_HEX);
    expect(
      eventSelector(
        'retiOP_stakeRemoved(uint64,uint16,uint64,address,uint64,uint64,uint64)'
      )
    ).toBe(STAKE_REMOVED_SELECTOR_HEX);
    expect(STAKE_ADDED_SELECTOR_HEX).toBe('962b4143');
    expect(STAKE_REMOVED_SELECTOR_HEX).toBe('12f4bd4b');
  });
});
