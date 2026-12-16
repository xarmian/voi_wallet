import {
  vector,
  vectors,
  changeVector,
  membersVector,
} from './proposalVectors';
import { randomBytes } from 'crypto';
import { decodeBase64, encodeBase64 } from 'tweetnacl-util';
import { decodeNote, encodeNote } from '../codec';
import { keyToSendUnder, sealMessage } from '../sendKey';
import { a, authMap, bytes, created, nonce } from './fixtures';

const prefix = 'voi-grp:v1:';
const raw = (data: Uint8Array) => prefix + encodeBase64(data);
function sized(n: number) {
  const shared = {
    commit: bytes(1),
    epk: bytes(2),
    wraps: Array.from({ length: n }, () => bytes(3, 48)),
  };
  return [
    { type: 1, ...shared, sealed: bytes(4, 72 + 66 + 96 * n) },
    { type: 2, ...shared, sealed: bytes(5, 72 + 16 + 32 * n) },
    { type: 3, group: a.addr },
    { type: 4, keyId: bytes(5, 16), sealed: bytes(6, 72) },
    { type: 5, keyId: bytes(5, 16), sealed: bytes(6, 73 + 667) },
  ] as const;
}
it.each([
  [2, 671, 435],
  [8, 1823, 1075],
  [16, 3359, 1927],
])('round trips %i members at the specified sizes', (n, create, update) => {
  const sizes = [create, update, 59, 135, 1023];
  sized(n).forEach((fields, i) => {
    const note = encodeNote(fields);
    expect(note).toHaveLength(sizes[i]);
    expect(decodeNote(note)).toEqual(fields);
  });
});
it('limits outgoing text by UTF-8 bytes and leaves space for a reply', async () => {
  const send = keyToSendUnder(await created(), authMap)!;
  const text = 'é'.repeat(317) + 'x';
  expect(sealMessage(send, a.addr, text, nonce).length).toBeLessThanOrEqual(
    1024
  );
  expect(() => sealMessage(send, a.addr, text + 'x', nonce)).toThrow();
  expect(prefix.length + 4 * Math.ceil((19 + 73 + 668) / 3)).toBeGreaterThan(
    1024
  );
});
it('rejects noncanonical base64 including nonzero pad bits', () => {
  const note = encodeNote({
    type: 3,
    group: 'OZM7LWK3LWSTQ3EF672N3OZFKL6EWPOEOJNEHQ4FWVWAKPBLGJNRGUK7UE',
  });
  for (const bad of [
    note + '=',
    note.slice(0, -1),
    note + '\n',
    note.slice(0, -2) + 't=',
    note.replace('A', '_'),
    note.replace('A', '-'),
  ])
    expect(decodeNote(bad)).toBeNull();
});
it.each([1, 2])(
  'recognizes reserved byte %i before checking type, size or count',
  (offset) => {
    for (const fields of sized(2)) {
      const data = decodeBase64(encodeNote(fields).slice(prefix.length));
      data[offset] = 1;
      expect(decodeNote(raw(data))).toBe('unknown');
      expect(decodeNote(raw(data.slice(0, 3)))).toBe('unknown');
      if ('wraps' in fields) {
        data[67] = 0;
        expect(decodeNote(raw(data))).toBe('unknown');
      }
    }
    const data = bytes(0, 3000);
    data[offset] = 255;
    expect(decodeNote(raw(data))).toBe('unknown');
    expect(decodeNote(raw(data) + '=')).toBeNull();
    expect(decodeNote(raw(data) + raw(data).slice(prefix.length))).toBeNull();
    expect(decodeNote(raw(data.slice(0, 2)))).toBeNull();
  }
);

it('limits unknown note versions to four digits', () => {
  expect(decodeNote('voi-grp:v9999:body')).toBe('unknown');
  expect(decodeNote('voi-grp:v10000:body')).toBeNull();
});

it('refuses truncated, extended and miscounted envelopes', () => {
  for (const fields of sized(2)) {
    const data = decodeBase64(encodeNote(fields).slice(prefix.length));
    if (fields.type === 1 || fields.type === 2) {
      for (const n of [0, 1, 3, 17]) {
        const bad = data.slice();
        bad[67] = n;
        expect(decodeNote(raw(bad))).toBeNull();
      }
    }
    const min =
      fields.type === 1
        ? data.length - 63
        : fields.type === 5
          ? 92
          : data.length;
    expect(decodeNote(raw(data.slice(0, min - 1)))).toBeNull();
    expect(decodeNote(raw(Uint8Array.of(...data, 0)))).toBeNull();
  }
});
it('handles 10,000 random chain inputs without throwing', () => {
  for (let i = 0; i < 10000; i++) {
    const noise = new Uint8Array(randomBytes(i % 4097));
    // A random body with a valid known header could itself be a valid note.
    if (noise.length >= 3 && noise[0] <= 5) noise[1] = 1;
    const note = i % 2 ? raw(noise) : prefix + new TextDecoder().decode(noise);
    const result = decodeNote(note);
    if (result !== null && result !== 'unknown')
      throw Error('Unexpected envelope');
  }
});

it('recognizes types six through eleven and leaves type twelve unknown', () => {
  for (const { body, data } of [...vectors, changeVector]) {
    const { note } = vector(body.type, data);
    const decoded = decodeNote(note);
    expect(decoded).toMatchObject({ type: body.type });
    if (decoded && decoded !== 'unknown')
      expect(encodeNote(decoded)).toBe(note);
  }
  expect(decodeNote(membersVector())).toMatchObject({ type: 11 });
  expect(decodeNote(vector(12, bytes(4)).note)).toBe('unknown');
  expect(decodeNote(vector(10, bytes(4)).note.slice(0, 15))).toBe('unknown');
  expect(decodeNote(vector(10, bytes(4)).note)).toBeNull();
  const bad = decodeBase64(membersVector().slice(prefix.length));
  bad[67] = 2;
  expect(decodeNote(raw(bad))).toBeNull();
});
it('rejects impossible sealed lengths for proposals and responses', () => {
  for (const [type, size] of [
    [6, 69],
    [7, 95],
    [7, 97],
    [7, 161],
    [8, 31],
    [8, 173],
    [9, 31],
    [9, 33],
  ])
    expect(decodeNote(vector(type, bytes(1, size)).note)).toBeNull();
});
