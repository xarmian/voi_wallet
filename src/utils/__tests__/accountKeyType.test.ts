/**
 * The key-type row on Account Info, and its "On {name}:" lines for the other
 * networks: one table, per network. Mimir's key type is read tolerantly, and
 * a missing or malformed body never throws; it counts as a failed read, so a
 * self-controlled account is not called "Standard" on its word.
 */
import { AccountMetadata, AccountType } from '@/types/wallet';
import {
  accountKeyTypeLabel,
  KeyTypeRekey,
  MimirKeyType,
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
    // Shorthand for a successful Mimir read that reported this key type.
    mimirKeyType?: string | null;
    mimir?: MimirKeyType;
  } = {}
) =>
  accountKeyTypeLabel({
    account: 'account' in overrides ? overrides.account : standard,
    rekey,
    accounts,
    mimir:
      'mimir' in overrides
        ? overrides.mimir
        : 'mimirKeyType' in overrides
          ? { read: true, keyType: overrides.mimirKeyType ?? null }
          : undefined,
    networkName: 'Algorand',
  });
const MIMIR_FAILED: MimirKeyType = { read: false };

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

  it('not rekeyed, with a failed Mimir read, is "Unknown: couldn\'t check {name}"', () => {
    expect(label({ status: 'self' }, { mimir: MIMIR_FAILED })).toBe(
      "Unknown: couldn't check Algorand"
    );
    expect(
      label({ status: 'self' }, { account: undefined, mimir: MIMIR_FAILED })
    ).toBe("Unknown: couldn't check Algorand");
  });

  it('a failed Mimir read leaves the labels that need no Mimir as they are', () => {
    expect(
      label(
        { status: 'self' },
        { account: { ...falcon, address: SOURCE }, mimir: MIMIR_FAILED }
      )
    ).toBe('Post-quantum (Falcon)');
    expect(
      label(
        { status: 'delegated', authAddress: FALCON },
        { mimir: MIMIR_FAILED }
      )
    ).toBe('Post-quantum (rekeyed)');
    expect(
      label(
        { status: 'delegated', authAddress: OUTSIDE },
        { mimir: MIMIR_FAILED }
      )
    ).toBe('Rekeyed to OUTSID...WXYZ');
    expect(label({ status: 'loading' }, { mimir: MIMIR_FAILED })).toBeNull();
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
    ).toEqual({ read: true, keyType: 'pqsig' });
  });

  // Mimir types account as nullable: null is its "no record" answer (an
  // address it hasn't indexed), a read with no key type, as for an absent
  // key_type.
  it('reads a null account as a read with no key type: "Standard"', () => {
    const mimir = mimirKeyTypeOf({ account: null });
    expect(mimir).toEqual({ read: true, keyType: null });
    expect(label({ status: 'self' }, { mimir })).toBe('Standard');
  });

  it.each([
    ['sig', { account: { key_type: 'sig' } }],
    ['msig', { account: { key_type: 'msig' } }],
    ['null', { account: { key_type: null } }],
    ['absent', { account: { created_round: 5 } }],
  ])('reads %s as not post-quantum: "Standard"', (_name, data) => {
    const mimir = mimirKeyTypeOf(data);
    expect(mimir.read).toBe(true);
    expect(label({ status: 'self' }, { mimir })).toBe('Standard');
  });

  it.each([
    ['a number', { account: { key_type: 7 } }],
    ['a string account', { account: 'pqsig' }],
    ['a number account', { account: 7 }],
    ['no account', {}],
    ['null data', null],
    ['undefined data', undefined],
    ['a string body', 'pqsig'],
  ])('never throws, and %s is a failed read, not "Standard"', (_name, data) => {
    expect(() => mimirKeyTypeOf(data)).not.toThrow();
    const mimir = mimirKeyTypeOf(data);
    expect(mimir).toEqual({ read: false });
    expect(label({ status: 'self' }, { mimir })).toBe(
      "Unknown: couldn't check Algorand"
    );
  });
});
