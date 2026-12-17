import {
  authSignedMessage,
  authStatusError,
  buildAuthApdus,
  encodeAuthPayload,
  encodeHdPath,
  CLA,
  INS_SIGN_ARBITRARY_DATA,
} from '../authRequest';
import { hex, v1, vectors, statuses } from './authVectors';

it.each(vectors)(
  'encodes index $index and the signed bytes',
  ({ index, account, apdus, message }) => {
    expect(hex(encodeHdPath(index))).toBe(apdus[0].slice(10));
    const data = new TextEncoder().encode(
      new TextDecoder().decode(v1.data).replace(vectors[0].account, account)
    );
    const frames = buildAuthApdus({ ...v1, derivationIndex: index, data });
    expect(
      frames.map(({ p1, data: chunk }) =>
        hex(
          Uint8Array.of(
            CLA,
            INS_SIGN_ARBITRARY_DATA,
            p1,
            0,
            chunk.length,
            ...chunk
          )
        )
      )
    ).toEqual(apdus);
    expect(hex(authSignedMessage(data, v1.authData))).toBe(message);
  }
);
it('encodes the last account', () =>
  expect(hex(encodeHdPath(0x7fffffff))).toBe(
    '2c0000801b010080ffffffff0000000000000000'
  ));
it.each([-1, 2 ** 31, 1.5])('rejects invalid index %p', (index) =>
  expect(() => encodeHdPath(index)).toThrow(
    expect.objectContaining({ code: 'LEDGER_INVALID_DERIVATION_INDEX' })
  )
);
it.each([
  [
    157,
    [
      [0, 20],
      [2, 250],
    ],
  ],
  [
    158,
    [
      [0, 20],
      [1, 250],
      [2, 1],
    ],
  ],
] as const)('chunks %i bytes of data', (length, expected) => {
  expect(
    buildAuthApdus({ ...v1, data: v1.data.slice(0, length) }).map(
      ({ p1, data }) => [p1, data.length]
    )
  ).toEqual(expected);
});
it.each([
  ['signerPublicKey', new Uint8Array(31)],
  ['signerPublicKey', new Uint8Array(32)],
  ['data', new Uint8Array()],
  ['data', new Uint8Array(512).fill(32)],
  ['data', Uint8Array.of(128)],
  ['data', Uint8Array.of(31)],
  ['domain', 'two words'],
  ['domain', '\x7f'],
  ['domain', ''],
  ['domain', 'z'.repeat(256)],
  ['requestId', new Uint8Array(256)],
  ['authData', new Uint8Array(32)],
  ['authData', v1.authData.slice(1)],
  ['authData', Uint8Array.of(...v1.authData, ...new Uint8Array(225))],
] as const)('validates %s', (field, value) => {
  expect(() => encodeAuthPayload({ ...v1, [field]: value })).toThrow(
    'Invalid Ledger auth request: ' + field
  );
});
it.each(statuses)('maps status %i', (sw, code) => {
  const error = authStatusError(sw);
  expect(error).toMatchObject({ code });
  if (code === 'LEDGER_AUTH_REQUEST_INVALID')
    expect(error.message).toContain('0x' + sw.toString(16));
});
