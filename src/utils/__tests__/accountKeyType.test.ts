/**
 * The display-only key-type row on Account Info: Mimir (Voi only) reports the
 * indexer's key type; "pqsig" reads as a post-quantum (Falcon) key. Anything
 * else, a missing field or another network shows no row, and nothing throws.
 */
import { NetworkId } from '@/types/network';
import { accountKeyTypeLabel } from '../accountKeyType';

describe('accountKeyTypeLabel', () => {
  it("labels 'pqsig' from Voi's Mimir", () => {
    expect(
      accountKeyTypeLabel(
        { account: { created_round: 5, key_type: 'pqsig' } },
        NetworkId.VOI_MAINNET
      )
    ).toBe('Key type: post-quantum (Falcon)');
  });

  it('shows nothing for another network', () => {
    expect(
      accountKeyTypeLabel(
        { account: { key_type: 'pqsig' } },
        NetworkId.ALGORAND_MAINNET
      )
    ).toBeNull();
  });

  it.each([
    ['sig', { account: { key_type: 'sig' } }],
    ['msig', { account: { key_type: 'msig' } }],
    ['null', { account: { key_type: null } }],
    ['absent', { account: { created_round: 5 } }],
    ['a number', { account: { key_type: 7 } }],
    ['no account', {}],
    ['null data', null],
    ['undefined data', undefined],
    ['a string body', 'pqsig'],
  ])('shows nothing for %s', (_name, data) => {
    expect(() =>
      accountKeyTypeLabel(data as never, NetworkId.VOI_MAINNET)
    ).not.toThrow();
    expect(
      accountKeyTypeLabel(data as never, NetworkId.VOI_MAINNET)
    ).toBeNull();
  });
});
