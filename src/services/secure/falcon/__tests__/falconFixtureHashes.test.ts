/**
 * The Falcon known-answer fixtures are byte-exact copies of the reviewed
 * sources, and their sha256 is the evidence of that (.prettierignore keeps the
 * formatter off them). Changing a fixture must be a deliberate edit here too.
 */
import { readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

const FIXTURES = resolve(__dirname, 'fixtures');

const PINNED: Record<string, string> = {
  'kat-vectors.json':
    '6e4f41b748f63a329d3485d20d75e6ca76fe3bbffd6adac5603e41fe9e50853d',
  'idx-4160-pqsig.json':
    'd4339f0273a47b014d7ca1242805319f61ee196a6989005e0fe2722cc237dab0',
  'idx-voi-pqsig-range.json':
    '3b4dbe9777df84ff5baa95234d9f81ad52af6b547380edbb237c34e2e24392e8',
};

describe('Falcon fixture integrity', () => {
  it('pins every file in fixtures/', () => {
    // Dotfiles (a local .DS_Store) are not fixtures.
    const files = readdirSync(FIXTURES).filter((f) => !f.startsWith('.'));
    expect(files.sort()).toEqual(Object.keys(PINNED).sort());
  });

  it.each(Object.entries(PINNED))('%s has its pinned sha256', (name, want) => {
    const bytes = new Uint8Array(readFileSync(resolve(FIXTURES, name)));
    expect(bytesToHex(sha256(bytes))).toBe(want);
  });
});
