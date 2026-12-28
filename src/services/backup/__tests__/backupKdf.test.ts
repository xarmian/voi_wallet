// Backup files must open whichever scrypt derived their key: the native module
// or the JavaScript fallback.
//
// The passwords and payloads here and in fixtures/backups-0.3.4.json are
// throwaway values: no real or test mnemonic, address or key. The fixtures were
// written by the 0.3.4 writer, when it derived every key in JavaScript.

jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  return {
    crypto: {
      getRandomBytes: async (byteCount: number): Promise<Uint8Array> =>
        Uint8Array.from(nodeCrypto.randomBytes(byteCount)),
    },
  };
});

import { scrypt as nodeScrypt, scryptSync } from 'crypto';
import type { EncryptedBackupFile, EncryptedBackupFileV2 } from '../types';
import fixtures from './fixtures/backups-0.3.4.json';

type Encryption = typeof import('../encryption');

type NativeScrypt = (
  pw: Uint8Array,
  salt: Uint8Array,
  keylen: number,
  opts: { N: number; r: number; p: number; maxmem?: number },
  cb: (err: Error | null, out: Uint8Array) => void
) => void;

const BACKUP_N = 2 ** 15;
const PAYLOAD = JSON.stringify({ synthetic: true, text: 'grün', n: [1, 2] });

/** Load a fresh copy of the backup code against the given native module. */
const loadWith = (qc: { scrypt?: NativeScrypt }): Encryption => {
  jest.resetModules();
  jest.doMock('react-native-quick-crypto', () => qc);
  return require('../encryption') as Encryption;
};

/** Node's scrypt is OpenSSL, as the native module is: not noble again. */
const correctNative = () =>
  jest.fn<void, Parameters<NativeScrypt>>((pw, salt, keylen, opts, cb) =>
    nodeScrypt(pw, salt, keylen, opts, cb)
  );

/** Native calls that derived the key of this file, by its salt. */
const derivationsOf = (
  native: jest.Mock<void, Parameters<NativeScrypt>>,
  file: EncryptedBackupFile
) =>
  native.mock.calls.filter(
    ([, salt, , opts]) =>
      opts.N === BACKUP_N && Buffer.from(salt).toString('hex') === file.salt
  );

let warn: jest.SpyInstance;
beforeEach(() => {
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  jest.dontMock('react-native-quick-crypto');
});

describe('files written by 0.3.4', () => {
  it.each(fixtures)('$name opens with and without native', async (fixture) => {
    const envelope = fixture.envelope as EncryptedBackupFile;

    const withNative = loadWith({ scrypt: correctNative() });
    await expect(
      withNative.decryptBackup(envelope, fixture.password)
    ).resolves.toBe(fixture.plaintext);

    const jsOnly = loadWith({});
    await expect(
      jsOnly.decryptBackup(envelope, fixture.password)
    ).resolves.toBe(fixture.plaintext);
  });
});

describe('files written by this version', () => {
  const passwords = [
    ['ASCII', 'throwaway passphrase for a test'],
    ['non-ASCII', 'throwaway größe 🔑 for a test'],
  ];

  it.each(passwords)(
    'written with native, opens in JavaScript (%s password)',
    async (_, password) => {
      const native = correctNative();
      const file = await loadWith({ scrypt: native }).encryptBackup(
        PAYLOAD,
        password
      );
      expect(derivationsOf(native, file)).toHaveLength(1);

      await expect(loadWith({}).decryptBackup(file, password)).resolves.toBe(
        PAYLOAD
      );
    }
  );

  it.each(passwords)(
    'written in JavaScript, opens with native (%s password)',
    async (_, password) => {
      const file = await loadWith({}).encryptBackup(PAYLOAD, password);

      const native = correctNative();
      await expect(
        loadWith({ scrypt: native }).decryptBackup(file, password)
      ).resolves.toBe(PAYLOAD);
      expect(derivationsOf(native, file)).toHaveLength(1);
    }
  );

  it('is never written from a native that is wrong at the backup settings', async () => {
    const wrongAtBackupCost = jest.fn<void, Parameters<NativeScrypt>>(
      (pw, salt, keylen, opts, cb) => {
        const out = scryptSync(pw, salt, keylen, opts);
        if (opts.N === BACKUP_N) out[0] ^= 1;
        cb(null, out);
      }
    );
    const password = passwords[1][1];
    const file = (await loadWith({ scrypt: wrongAtBackupCost }).encryptBackup(
      PAYLOAD,
      password
    )) as EncryptedBackupFileV2;
    expect(file.kdfParams.N).toBe(BACKUP_N);
    expect(derivationsOf(wrongAtBackupCost, file)).toHaveLength(0);

    await expect(loadWith({}).decryptBackup(file, password)).resolves.toBe(
      PAYLOAD
    );
  });
});
