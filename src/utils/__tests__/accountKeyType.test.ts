/**
 * The key-type row on Account Info, and its "On {name}:" lines for the other
 * networks: one table, per network. Mimir's key type is read tolerantly, and
 * a missing or malformed body never throws.
 */
import { AccountMetadata, AccountType } from '@/types/wallet';
import {
  accountKeyTypeLabel,
  KeyTypeRekey,
  mimirKeyTypeOf,
} from '../accountKeyType';

const SOURCE = 'SOURCEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const FALCON = 'FALCONBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const OUTSIDE = 'OUTSIDECCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCWXYZ';

const standard = {
  id: 'a',
  address: SOURCE,
  type: AccountType.STANDARD,
} as AccountMetadata;
const falcon = {
  id: 'f',
  address: FALCON,
  type: AccountType.FALCON,
} as AccountMetadata;
const accounts = [standard, falcon];

const label = (
  rekey: KeyTypeRekey,
  overrides: {
    account?: AccountMetadata;
    mimirKeyType?: string | null;
  } = {}
) =>
  accountKeyTypeLabel({
    account: 'account' in overrides ? overrides.account : standard,
    rekey,
    accounts,
    mimirKeyType: overrides.mimirKeyType,
    networkName: 'Algorand',
  });

describe('accountKeyTypeLabel', () => {
  it('a FALCON record is "Post-quantum (Falcon)"', () => {
    expect(
      label({ status: 'self' }, { account: { ...falcon, address: SOURCE } })
    ).toBe('Post-quantum (Falcon)');
  });

  it('rekeyed to a FALCON record in this wallet is "Post-quantum (rekeyed)"', () => {
    expect(label({ status: 'delegated', authAddress: FALCON })).toBe(
      'Post-quantum (rekeyed)'
    );
    // The record in this wallet decides, whatever Mimir reports.
    expect(
      label(
        { status: 'delegated', authAddress: FALCON },
        { mimirKeyType: 'pqsig' }
      )
    ).toBe('Post-quantum (rekeyed)');
  });

  it('rekeyed, with Mimir reporting pqsig, is "Post-quantum (key not in this wallet)"', () => {
    expect(
      label(
        { status: 'delegated', authAddress: OUTSIDE },
        { mimirKeyType: 'pqsig' }
      )
    ).toBe('Post-quantum (key not in this wallet)');
  });

  it('rekeyed otherwise is "Rekeyed to {short}"', () => {
    expect(label({ status: 'delegated', authAddress: OUTSIDE })).toBe(
      'Rekeyed to OUTSID...WXYZ'
    );
    expect(
      label(
        { status: 'delegated', authAddress: OUTSIDE },
        { mimirKeyType: 'sig' }
      )
    ).toBe('Rekeyed to OUTSID...WXYZ');
  });

  it('not rekeyed, with Mimir reporting pqsig, is "Post-quantum (Falcon)"', () => {
    expect(label({ status: 'self' }, { mimirKeyType: 'pqsig' })).toBe(
      'Post-quantum (Falcon)'
    );
    // An address this wallet doesn't hold (another person's profile).
    expect(
      label({ status: 'self' }, { account: undefined, mimirKeyType: 'pqsig' })
    ).toBe('Post-quantum (Falcon)');
  });

  it('not rekeyed otherwise is "Standard"', () => {
    expect(label({ status: 'self' })).toBe('Standard');
    expect(label({ status: 'self' }, { mimirKeyType: 'sig' })).toBe('Standard');
    expect(label({ status: 'self' }, { account: undefined })).toBe('Standard');
  });

  it('a failed lookup is "Unknown: couldn\'t check {name}"', () => {
    expect(label({ status: 'failed' })).toBe(
      "Unknown: couldn't check Algorand"
    );
    // Mimir can't stand in for the network's own answer.
    expect(label({ status: 'failed' }, { mimirKeyType: 'pqsig' })).toBe(
      "Unknown: couldn't check Algorand"
    );
  });

  it('shows nothing while the lookup is loading', () => {
    expect(label({ status: 'loading' })).toBeNull();
    expect(label({ status: 'loading' }, { mimirKeyType: 'pqsig' })).toBeNull();
  });
});

describe('mimirKeyTypeOf', () => {
  it("reads 'pqsig' from Mimir's account info", () => {
    expect(
      mimirKeyTypeOf({ account: { created_round: 5, key_type: 'pqsig' } })
    ).toBe('pqsig');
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
  ])('never throws, and %s is not post-quantum', (_name, data) => {
    expect(() => mimirKeyTypeOf(data)).not.toThrow();
    expect(mimirKeyTypeOf(data)).not.toBe('pqsig');
    expect(
      label({ status: 'self' }, { mimirKeyType: mimirKeyTypeOf(data) })
    ).toBe('Standard');
  });
});
