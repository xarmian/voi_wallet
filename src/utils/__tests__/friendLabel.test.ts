import { makeAddress } from '@/__tests__/fixtures/algorand';
import { InvalidNicknameError } from '@/types/social';
import { formatAddress } from '../address';
import {
  addressAccessibilityLabel,
  friendLabel,
  labelText,
  matchingFriends,
  parseNickname,
  verifiedEnvoiName,
} from '../friendLabel';

const address = makeAddress(3);
const saved = {
  id: 'a',
  address,
  envoiName: 'alice.voi',
  addedAt: 1,
  isFavorite: false,
  profileLastUpdated: 1,
};

it('quotes only nicknames and prefers them over verified names and short addresses', () => {
  const local = friendLabel({ ...saved, nickname: 'Mom' }, address);
  expect(local).toMatchObject({
    kind: 'nickname',
    text: 'Mom',
    envoiName: 'alice.voi',
    address,
    short: formatAddress(address),
  });
  expect(labelText(local)).toBe('“Mom”');
  expect(labelText(friendLabel(saved, address))).toBe('alice.voi');
  expect(labelText(friendLabel(undefined, address))).toBe(
    formatAddress(address)
  );
});

it.each([
  { nameAddress: makeAddress(4) },
  { dismissedNameAddress: makeAddress(5) },
  { envoiName: 'ali“ce.voi' },
  { envoiName: 'alice.voi”' },
])('ignores moved or quoted names %j', (fields) => {
  const friend = { ...saved, ...fields };
  expect(verifiedEnvoiName(friend)).toBeUndefined();
  expect(friendLabel(friend, address).kind).toBe('address');
  expect(
    friendLabel({ ...friend, nickname: 'Mom' }, address).envoiName
  ).toBeUndefined();
});

describe('matchingFriends', () => {
  it('matches a nickname substring regardless of case and surrounding spaces', () => {
    const mom = { ...saved, nickname: 'Grandmom' };
    expect(matchingFriends([mom], ' MoM ')).toEqual([mom]);
  });

  it('matches a verified Envoi name substring', () => {
    expect(matchingFriends([saved], 'LiCe')).toEqual([saved]);
  });

  it.each(['nameAddress', 'dismissedNameAddress'] as const)(
    'ignores an Envoi name with %s set',
    (field) => {
      const friend = { ...saved, [field]: makeAddress(4) };
      expect(matchingFriends([friend], 'alice.voi')).toEqual([]);
    }
  );

  it('matches an address substring regardless of case', () => {
    expect(
      matchingFriends([saved], address.slice(5, 15).toLowerCase())
    ).toEqual([saved]);
  });

  it('returns no matches for empty or whitespace input', () => {
    expect(matchingFriends([saved], '')).toEqual([]);
    expect(matchingFriends([saved], '   ')).toEqual([]);
  });

  it('keeps the original order and limits matches to five by default', () => {
    const friends = [4, 2, 6, 1, 5, 3].map((id) => ({
      address: makeAddress(id),
      nickname: `Friend ${id}`,
    }));
    expect(matchingFriends(friends, 'friend')).toEqual(friends.slice(0, 5));
    expect(matchingFriends(friends, 'friend', 2)).toEqual(friends.slice(0, 2));
    expect(matchingFriends(friends, 'friend', 0)).toEqual([]);
  });
});

describe('parseNickname', () => {
  it.each([
    [undefined, undefined],
    [' \u200b  ', undefined],
    ['  B\u200bob\u202e \t Smith ', 'Bob Smith'],
    ...[
      'Bob',
      'Dr. Bob',
      "St. Paul's mom",
      'ABC-WXYZ',
      'ABC…WXY1',
      'A'.repeat(32),
      'A'.repeat(15) + ' ' + 'Z'.repeat(16),
      '🙂'.repeat(32),
    ].map((value): [string, string] => [value, value]),
  ])('normalizes and accepts %j', (value, want) =>
    expect(parseNickname(value)).toBe(want)
  );
  it.each([
    ['🙂'.repeat(33), '32 characters'],
    ['A'.repeat(57), '32 characters'],
    ...['"', '“', '”'].map((q) => ['A' + q + 'B', 'quotation marks']),
    ...[
      'bob.voi',
      'x.algo',
      'a．１２',
      'a․字',
      'a。рус',
      'a﹒é',
      'x.\u200bvoi ',
    ].map((name) => [name, '.voi or .algo']),
    [address, 'an address'],
    ['A'.repeat(58), 'look like an address'],
    ['x ' + 'z'.repeat(58) + '!', 'look like an address'],
    ...['ABCDEF...WXYZ', 'abcd…wxyz', 'ABC … 234', 'ABCDEFGH ... 234567AB'].map(
      (name) => [name, 'shortened address']
    ),
  ])('rejects %j with a specific message', (input, reason) => {
    expect(() => parseNickname(input)).toThrow(InvalidNicknameError);
    expect(() => parseNickname(input)).toThrow(reason);
  });
});

it.each(['Envoi', 'NFD'] as const)(
  'speaks the %s name alongside a nickname',
  (nameService) => {
    const envoiName = nameService === 'NFD' ? 'alice.algo' : 'alice.voi';
    const label = friendLabel(
      { ...saved, envoiName, nickname: 'Mom', nameService },
      address
    );
    expect(addressAccessibilityLabel(label)).toContain(
      nameService + ' name ' + envoiName
    );
  }
);
