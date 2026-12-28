// Unit tests for the native-first scrypt KDF shim (HT-138 fix).
//
// The shim swaps the at-rest scrypt engine to native (react-native-quick-crypto)
// on device while keeping @noble as a byte-identical fallback. jest has no native
// runtime, so these tests exercise the fallback path AND pin the byte contract
// that makes the swap safe: identical output to @noble means existing v2 blobs
// stay decryptable with no envelope change.

import { scrypt as nodeScrypt, scryptSync } from 'crypto';
import {
  scryptRaw,
  BACKUP_SCRYPT_KAT,
  SCRYPT_PARITY_KAT,
  getScryptBackend,
  __resetScryptBackendForTests,
} from '../scryptKdf';
import { scryptAsync } from '@noble/hashes/scrypt';
import { utf8ToBytes, bytesToHex } from '@noble/hashes/utils';

const MAXMEM = 256 * 1024 * 1024;

beforeEach(() => {
  __resetScryptBackendForTests();
});

describe('scryptKdf shim', () => {
  it('reproduces the hardcoded parity KAT via the @noble fallback', async () => {
    // Pins the vector the on-device native backend must reproduce before it is
    // trusted. If @noble ever changed output for these params, this catches it.
    const out = await scryptRaw(
      SCRYPT_PARITY_KAT.pw,
      utf8ToBytes(SCRYPT_PARITY_KAT.salt),
      SCRYPT_PARITY_KAT.params
    );
    expect(bytesToHex(out)).toBe(SCRYPT_PARITY_KAT.expectedHex);
  });

  it('resolves to the JS backend under jest (no native module present)', async () => {
    await scryptRaw('pin-123456', utf8ToBytes('0123456789abcdef'), {
      N: 256,
      r: 8,
      p: 1,
      dkLen: 32,
    });
    expect(getScryptBackend()).toBe('js');
  });

  it('output is byte-identical to a direct @noble derivation (v2-blob compatibility)', async () => {
    const secret = 'correct horse battery staple';
    const salt = utf8ToBytes('another-salt-16b');
    const params = { N: 1024, r: 8, p: 1, dkLen: 32 };

    const viaShim = await scryptRaw(secret, salt, params);
    const viaNoble = await scryptAsync(utf8ToBytes(secret), salt, {
      ...params,
      maxmem: MAXMEM,
    });

    expect(bytesToHex(viaShim)).toBe(bytesToHex(viaNoble));
  });

  it('honors dkLen', async () => {
    const out = await scryptRaw('x', utf8ToBytes('saltsaltsaltsalt'), {
      N: 256,
      r: 8,
      p: 1,
      dkLen: 64,
    });
    expect(out.length).toBe(64);
  });
});

const SECRET = 'leak-canary-password-7f3a';
const SALT = 'leak-canary-salt-9c1e';
const ERR_MSG = 'leak-canary-native-error-message';
// An identifier-shaped secret smuggled in as Error.name must not be logged.
const HOSTILE_NAME = 'leakCanaryPassword7f3a';

type Mod = typeof import('../scryptKdf');

/** Load a fresh copy of the shim against the given quick-crypto module. */
const loadWith = (qc: Record<string, unknown>): Mod => {
  jest.resetModules();
  jest.doMock('react-native-quick-crypto', () => qc);
  return require('../scryptKdf') as Mod;
};

/** Every warn arg must be a plain string free of inputs, outputs and error text. */
const assertNoLeak = (
  warn: jest.SpyInstance,
  derived: Uint8Array,
  alsoForbidden: string[] = []
) => {
  const forbidden = [
    SECRET,
    SALT,
    bytesToHex(utf8ToBytes(SALT)),
    bytesToHex(derived),
    SCRYPT_PARITY_KAT.pw,
    SCRYPT_PARITY_KAT.salt,
    SCRYPT_PARITY_KAT.expectedHex,
    ERR_MSG,
    HOSTILE_NAME,
    ...alsoForbidden,
  ];
  for (const call of warn.mock.calls) {
    for (const arg of call) {
      expect(typeof arg).toBe('string');
      for (const f of forbidden) expect(arg as string).not.toContain(f);
    }
  }
};

// DR-7 / HT-377: every fallback path is LOUD in all builds (console.warn, which
// release bundles keep) and logs ONLY the backend name and the error class.
describe('scryptKdf loud fallback (DR-7)', () => {
  const PARAMS = { N: 256, r: 8, p: 1, dkLen: 32 };

  /** A fake native scrypt: correct on the parity KAT, then per `mode`. */
  const fakeNative =
    (mode: 'throw-on-parity' | 'throw-after-parity' | 'getter-after-parity') =>
    (
      pw: Uint8Array,
      salt: Uint8Array,
      keylen: number,
      opts: { N: number; r: number; p: number; maxmem?: number },
      cb: (err: Error | null, out: Uint8Array) => void
    ) => {
      const isParity =
        bytesToHex(pw) === bytesToHex(utf8ToBytes(SCRYPT_PARITY_KAT.pw));
      if (mode === 'throw-on-parity' || !isParity) {
        const err =
          mode === 'throw-on-parity'
            ? new TypeError(ERR_MSG)
            : mode === 'getter-after-parity'
              ? Object.defineProperty(new Error(ERR_MSG), 'name', {
                  get() {
                    throw new Error('name getter');
                  },
                })
              : Object.assign(new Error(ERR_MSG), { name: HOSTILE_NAME });
        cb(err, new Uint8Array());
        return;
      }
      scryptAsync(pw, salt, { ...opts, dkLen: keylen }).then(
        (out) => cb(null, out),
        (e: Error) => cb(e, new Uint8Array())
      );
    };

  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
    jest.dontMock('react-native-quick-crypto');
  });

  it('warns (backend name only) when the native module is absent', async () => {
    const mod = loadWith({});
    const out = await mod.scryptRaw(SECRET, utf8ToBytes(SALT), PARAMS);
    expect(mod.getScryptBackend()).toBe('js');
    // Exact equality: nothing beyond the fixed message can ride along.
    expect(warn.mock.calls).toEqual([
      [
        '[scryptKdf] backend=js: native scrypt module unavailable; using @noble fallback',
      ],
    ]);
    assertNoLeak(warn, out);
  });

  it('warns with the error class only when native throws during the parity check', async () => {
    const mod = loadWith({ scrypt: fakeNative('throw-on-parity') });
    const out = await mod.scryptRaw(SECRET, utf8ToBytes(SALT), PARAMS);
    expect(mod.getScryptBackend()).toBe('js');
    expect(warn.mock.calls).toEqual([
      [
        '[scryptKdf] backend=js: native scrypt threw during parity check; using @noble fallback',
        'TypeError',
      ],
    ]);
    assertNoLeak(warn, out);
  });

  it('warns with the error class only when a native call fails after parity passed', async () => {
    const mod = loadWith({ scrypt: fakeNative('throw-after-parity') });
    const out = await mod.scryptRaw(SECRET, utf8ToBytes(SALT), PARAMS);
    // Backend selection is unchanged: parity passed, so native stays selected
    // and only THIS call degrades to @noble (still byte-identical).
    expect(mod.getScryptBackend()).toBe('native');
    const viaNoble = await scryptAsync(utf8ToBytes(SECRET), utf8ToBytes(SALT), {
      ...PARAMS,
      maxmem: MAXMEM,
    });
    expect(bytesToHex(out)).toBe(bytesToHex(viaNoble));
    expect(warn.mock.calls).toEqual([
      [
        '[scryptKdf] backend=native: native call failed; @noble for this call',
        'Error(custom)',
      ],
    ]);
    assertNoLeak(warn, out);
  });

  it('still falls back when the error has a throwing name getter', async () => {
    const mod = loadWith({ scrypt: fakeNative('getter-after-parity') });
    await expect(
      mod.scryptRaw(SECRET, utf8ToBytes(SALT), PARAMS)
    ).resolves.toBeDefined();
    expect(mod.getScryptBackend()).toBe('native');
    expect(warn.mock.calls).toEqual([
      [
        '[scryptKdf] backend=native: native call failed; @noble for this call',
        'Error(unreadable)',
      ],
    ]);
  });

  it('warns (backend name only) when native fails byte-parity', async () => {
    const wrong = (
      _pw: Uint8Array,
      _salt: Uint8Array,
      keylen: number,
      _opts: unknown,
      cb: (err: Error | null, out: Uint8Array) => void
    ) => cb(null, new Uint8Array(keylen)); // all-zero output: present but WRONG
    const mod = loadWith({ scrypt: wrong });
    const out = await mod.scryptRaw(SECRET, utf8ToBytes(SALT), PARAMS);
    expect(mod.getScryptBackend()).toBe('js');
    expect(warn.mock.calls).toEqual([
      [
        '[scryptKdf] backend=js: native scrypt failed byte-parity; using @noble fallback',
      ],
    ]);
    assertNoLeak(warn, out);
  });

  it('stays silent when native passes parity and succeeds', async () => {
    const ok = (
      pw: Uint8Array,
      salt: Uint8Array,
      keylen: number,
      opts: { N: number; r: number; p: number; maxmem?: number },
      cb: (err: Error | null, out: Uint8Array) => void
    ) => {
      scryptAsync(pw, salt, { ...opts, dkLen: keylen }).then(
        (out) => cb(null, out),
        (e: Error) => cb(e, new Uint8Array())
      );
    };
    const mod = loadWith({ scrypt: ok });
    await mod.scryptRaw(SECRET, utf8ToBytes(SALT), PARAMS);
    expect(mod.getScryptBackend()).toBe('native');
    expect(warn).not.toHaveBeenCalled();
  });
});

// Backups use native only after it also reproduced a vector at their own cost
// settings: a file written from wrong bytes could never be opened again.
describe('scryptForBackup', () => {
  const BACKUP_PARAMS = { N: 2 ** 15, r: 8, p: 1, dkLen: 32 };

  type NativeOptions = { N: number; r: number; p: number; maxmem?: number };
  type NativeCallback = (err: Error | null, out: Uint8Array) => void;
  type NativeArgs = [
    pw: Uint8Array,
    salt: Uint8Array,
    keylen: number,
    opts: NativeOptions,
    cb: NativeCallback,
  ];

  const isBackupCheck = ([pw, , , opts]: NativeArgs) =>
    opts.N === BACKUP_PARAMS.N &&
    bytesToHex(pw) === bytesToHex(utf8ToBytes(BACKUP_SCRYPT_KAT.pw));

  /** Node's scrypt (OpenSSL) as the native module; `intercept` may take a call. */
  const nativeModule = (
    intercept: (args: NativeArgs) => boolean = () => false
  ) =>
    jest.fn((...args: NativeArgs) => {
      if (intercept(args)) return;
      const [pw, salt, keylen, opts, cb] = args;
      nodeScrypt(pw, salt, keylen, opts, cb);
    });

  const callsAtBackupCost = (native: ReturnType<typeof nativeModule>) =>
    native.mock.calls.filter(([, , , opts]) => opts.N === BACKUP_PARAMS.N);

  const viaNoble = async (params: typeof BACKUP_PARAMS, secret = SECRET) =>
    bytesToHex(
      await scryptAsync(utf8ToBytes(secret), utf8ToBytes(SALT), {
        ...params,
        maxmem: MAXMEM,
      })
    );

  const backupKatText = () => [
    BACKUP_SCRYPT_KAT.pw,
    BACKUP_SCRYPT_KAT.salt,
    BACKUP_SCRYPT_KAT.expectedHex,
  ];

  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
    jest.dontMock('react-native-quick-crypto');
  });

  it('has a vector that noble and OpenSSL both reproduce', async () => {
    const { pw, salt, params, expectedHex } = BACKUP_SCRYPT_KAT;
    expect(params).toEqual(BACKUP_PARAMS);
    // Non-ASCII, so the check also covers how the password is encoded.
    expect(utf8ToBytes(pw).length).toBeGreaterThan(pw.length);

    const noble = await scryptAsync(utf8ToBytes(pw), utf8ToBytes(salt), {
      ...params,
      maxmem: MAXMEM,
    });
    expect(bytesToHex(noble)).toBe(expectedHex);

    const { N, r, p, dkLen } = params;
    const openssl = scryptSync(utf8ToBytes(pw), utf8ToBytes(salt), dkLen, {
      N,
      r,
      p,
      maxmem: MAXMEM,
    });
    expect(openssl.toString('hex')).toBe(expectedHex);
  });

  it('uses noble when native is wrong only at the backup settings', async () => {
    const native = nativeModule(([pw, salt, keylen, opts, cb]) => {
      if (opts.N !== BACKUP_PARAMS.N) return false;
      const wrong = scryptSync(pw, salt, keylen, opts);
      wrong[keylen - 1] ^= 1;
      cb(null, wrong);
      return true;
    });
    const mod = loadWith({ scrypt: native });

    const out = await mod.scryptForBackup(
      SECRET,
      utf8ToBytes(SALT),
      BACKUP_PARAMS
    );
    expect(bytesToHex(out)).toBe(await viaNoble(BACKUP_PARAMS));
    expect(mod.getScryptBackend()).toBe('native');

    // The verdict is kept: a second backup neither checks nor warns again.
    await mod.scryptForBackup(SECRET, utf8ToBytes(SALT), BACKUP_PARAMS);
    expect(callsAtBackupCost(native)).toHaveLength(1);
    expect(native.mock.calls.filter(isBackupCheck)).toHaveLength(1);
    expect(warn.mock.calls).toEqual([
      [
        '[scryptKdf] backend=native: native scrypt failed byte-parity at the backup settings; using @noble for backups',
      ],
    ]);
    assertNoLeak(warn, out, backupKatText());

    // The wallet's own keys still use native.
    const unlockParams = { ...BACKUP_PARAMS, N: 256 };
    const unlock = await mod.scryptRaw(SECRET, utf8ToBytes(SALT), unlockParams);
    expect(bytesToHex(unlock)).toBe(await viaNoble(unlockParams));
    expect(native.mock.calls.filter(([, , , o]) => o.N === 256)).toHaveLength(
      1
    );
  });

  it('uses noble when native throws at the backup settings', async () => {
    const native = nativeModule((args) => {
      if (args[3].N !== BACKUP_PARAMS.N) return false;
      args[4](new RangeError(ERR_MSG), new Uint8Array());
      return true;
    });
    const mod = loadWith({ scrypt: native });

    const out = await mod.scryptForBackup(
      SECRET,
      utf8ToBytes(SALT),
      BACKUP_PARAMS
    );
    expect(bytesToHex(out)).toBe(await viaNoble(BACKUP_PARAMS));
    expect(mod.getScryptBackend()).toBe('native');
    expect(callsAtBackupCost(native)).toHaveLength(1);
    expect(native.mock.calls.filter(isBackupCheck)).toHaveLength(1);
    expect(warn.mock.calls).toEqual([
      [
        '[scryptKdf] backend=native: native scrypt threw during the check at the backup settings; using @noble for backups',
        'RangeError',
      ],
    ]);
    assertNoLeak(warn, out, backupKatText());
  });

  it('uses noble for a call that fails after both checks passed', async () => {
    const native = nativeModule((args) => {
      if (args[3].N !== BACKUP_PARAMS.N || isBackupCheck(args)) return false;
      args[4](
        Object.assign(new Error(ERR_MSG), { name: HOSTILE_NAME }),
        new Uint8Array()
      );
      return true;
    });
    const mod = loadWith({ scrypt: native });

    const out = await mod.scryptForBackup(
      SECRET,
      utf8ToBytes(SALT),
      BACKUP_PARAMS
    );
    expect(bytesToHex(out)).toBe(await viaNoble(BACKUP_PARAMS));
    expect(callsAtBackupCost(native)).toHaveLength(2);
    expect(warn.mock.calls).toEqual([
      [
        '[scryptKdf] backend=native: native call failed; @noble for this call',
        'Error(custom)',
      ],
    ]);
    assertNoLeak(warn, out, backupKatText());
  });

  it.each([
    ['N', { ...BACKUP_PARAMS, N: 2 ** 14 }],
    ['r', { ...BACKUP_PARAMS, r: 4 }],
    ['p', { ...BACKUP_PARAMS, p: 2 }],
    ['dkLen', { ...BACKUP_PARAMS, dkLen: 64 }],
  ])(
    'uses noble, silently, when %s is not the checked value',
    async (_, params) => {
      const native = nativeModule();
      const mod = loadWith({ scrypt: native });
      const out = await mod.scryptForBackup(SECRET, utf8ToBytes(SALT), params);
      expect(bytesToHex(out)).toBe(await viaNoble(params));
      expect(native).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    }
  );

  it('checks once for overlapping first calls, then uses native', async () => {
    const native = nativeModule();
    const mod = loadWith({ scrypt: native });
    const [a, b] = await Promise.all([
      mod.scryptForBackup(SECRET, utf8ToBytes(SALT), BACKUP_PARAMS),
      mod.scryptForBackup('größe', utf8ToBytes(SALT), BACKUP_PARAMS),
    ]);
    expect(bytesToHex(a)).toBe(await viaNoble(BACKUP_PARAMS));
    expect(bytesToHex(b)).toBe(await viaNoble(BACKUP_PARAMS, 'größe'));
    expect(native.mock.calls.filter(isBackupCheck)).toHaveLength(1);
    expect(callsAtBackupCost(native)).toHaveLength(3);
    expect(warn).not.toHaveBeenCalled();
  });

  it('never tries a native that failed the small vector', async () => {
    const native = nativeModule(([, , keylen, opts, cb]) => {
      if (opts.N === BACKUP_PARAMS.N) return false;
      cb(null, new Uint8Array(keylen));
      return true;
    });
    const mod = loadWith({ scrypt: native });
    const out = await mod.scryptForBackup(
      SECRET,
      utf8ToBytes(SALT),
      BACKUP_PARAMS
    );
    expect(bytesToHex(out)).toBe(await viaNoble(BACKUP_PARAMS));
    expect(mod.getScryptBackend()).toBe('js');
    expect(callsAtBackupCost(native)).toHaveLength(0);
  });

  it('adds no check to scryptRaw', async () => {
    const native = nativeModule();
    const mod = loadWith({ scrypt: native });
    await mod.scryptRaw(SECRET, utf8ToBytes(SALT), BACKUP_PARAMS);
    expect(native.mock.calls.filter(isBackupCheck)).toHaveLength(0);
    expect(callsAtBackupCost(native)).toHaveLength(1);
  });
});
