import { makeAddress } from '@/__tests__/fixtures/algorand';
import { InvalidNicknameError } from '@/types/social';
import { formatAddress } from '../address';
import {
  friendLabel,
  labelText,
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
    ].map((name) => [name, 'Envoi name']),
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
