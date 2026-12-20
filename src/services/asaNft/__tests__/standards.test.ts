import {
  isArc3,
  substituteId,
  parseArc3,
  latestArc69,
  primitiveProperties,
  plainImageUrl,
} from '../standards';
const metadata = 'https://example.org/meta/2002.json';
const b64 = (s: string) => Buffer.from(s).toString('base64');
function note(round: number, intraRoundOffset: number, fields: object) {
  return {
    round,
    intraRoundOffset,
    note: b64(JSON.stringify({ standard: 'arc69', ...fields })),
  };
}
it('detects ARC-3 by a #arc3 URL, an arc3 name or an @arc3 name suffix', () => {
  expect(isArc3('', 'ipfs://cid#arc3')).toBe(true);
  expect(isArc3('arc3', '')).toBe(true);
  expect(isArc3('Art@arc3', '')).toBe(true);
  expect(isArc3('xarc3y', '')).toBe(false);
});
it('replaces {id} with the asset id in the URL and in metadata URIs', () => {
  expect(substituteId('https://example.org/meta/{id}.json', 2002)).toBe(
    metadata
  );
  expect(parseArc3({ image: 'img/{id}.png' }, metadata, 2002)?.image).toBe(
    'https://example.org/meta/img/2002.png'
  );
});
it('resolves a relative image against the metadata URL', () => {
  expect(parseArc3({ image: 'img/2002.png' }, metadata, 2002)?.image).toBe(
    'https://example.org/meta/img/2002.png'
  );
});
it('normalizes an ipfs image to the gateway', () => {
  const cid = 'QmfM89SDKizrDec6JoohuoZVBJGBUDCMRumJRHD5Q99Ffk';
  expect(parseArc3({ image: 'ipfs://' + cid }, metadata, 2002)?.image).toBe(
    'https://ipfs.io/ipfs/' + cid
  );
});
it('picks the latest valid ARC-69 note by round and offset, ignoring invalid or non-arc69 notes', () => {
  expect(
    latestArc69([
      note(20, 3, {
        description: 'Season 2',
        properties: { Background: 'Teal', Rank: 7 },
        external_url: 'https://example.org',
      }),
      note(10, 5, { description: 'Old' }),
      note(20, 2, {}),
      note(30, 1, { standard: 'other' }),
      { round: 40, intraRoundOffset: 0, note: b64('not json') },
    ])
  ).toEqual({
    description: 'Season 2',
    properties: { Background: 'Teal', Rank: 7 },
    externalUrl: 'https://example.org',
  });
});
it('maps deprecated ARC-69 attributes to properties', () => {
  expect(
    latestArc69([
      note(1, 0, {
        external_url: 'http://example.org',
        attributes: [{ trait_type: 'Rank', value: 7 }],
      }),
    ])
  ).toEqual({ properties: { Rank: 7 } });
});
it('keeps only primitive property values, as safe text', () => {
  expect(
    primitiveProperties({
      '\u200b': 1,
      'Sea\u202e': 'Bl\u200bue',
      A: false,
      n: 7,
      x: {},
      y: [],
      z: null,
    })
  ).toEqual({ Sea: 'Blue', A: false, n: 7 });
});
it('treats an ARC-69 URL ending in #v, #a, #p or #h as non-image media', () => {
  for (const fragment of ['v', 'a', 'p', 'h'])
    expect(plainImageUrl('ipfs://cid#' + fragment)).toBeUndefined();
  expect(plainImageUrl('ipfs://cid#i')).toBe('https://ipfs.io/ipfs/cid');
});
it('strips control and bidi characters from names and descriptions', () => {
  expect(
    parseArc3({ name: 'X\u202e', description: 'A\nB' }, metadata, 1)
  ).toMatchObject({ name: 'X', description: 'A B' });
});
it('rejects metadata over the size cap and notes over 1024 bytes', () => {
  expect(parseArc3({ name: 'x'.repeat(50001) }, metadata, 1)).toBeNull();
  expect(
    latestArc69([note(1, 0, { description: 'é'.repeat(510) })])
  ).toBeNull();
});
