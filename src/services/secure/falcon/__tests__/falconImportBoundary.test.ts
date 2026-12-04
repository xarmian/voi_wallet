/**
 * Only falconKeys.ts touches the Falcon native module and the algosdk
 * post-quantum key and address primitives. Every other caller goes through
 * its gated API, so the self-test and zeroing cannot be bypassed.
 *
 * Only saltScan.ts computes the salted-address hash ("PQA" domain) itself,
 * and only saltScan.ts and falconKeys.ts mint the watch-only
 * NonCanonicalPQAddress brand. The only module that turns a branded address
 * into an account is the watch helper, and it calls addWatchAccount only.
 */
import fs from 'fs';
import path from 'path';

const root = path.resolve(__dirname, '../../../..');
const FALCON_KEYS = 'services/secure/falcon/falconKeys.ts';
const SELF_TEST = 'services/secure/falcon/selfTest.ts';
const CRYPTO_SELF_TEST = 'dev/cryptoSelfTest.ts';
const SALT_SCAN = 'services/secure/falcon/saltScan.ts';
const WATCH_HELPER = 'services/wallet/nonCanonicalWatch.ts';

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === '__tests__' || entry.name === '__mocks__'
        ? []
        : sources(file);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)
      ? [file]
      : [];
  });
}

const files = sources(root);
const hits = (pattern: RegExp) =>
  files
    // Fresh regex per file: a shared /g regex keeps lastIndex between files.
    .filter((file) =>
      new RegExp(pattern.source).test(fs.readFileSync(file, 'utf8'))
    )
    .map((file) => path.relative(root, file))
    .sort();

const subsetOf = (found: string[], allowed: string[]) =>
  found.filter((f) => !allowed.includes(f));

describe('Falcon import boundary', () => {
  it('falconKeys.ts exists and holds the native module and addressFromPQKey', () => {
    const text = fs.readFileSync(path.join(root, FALCON_KEYS), 'utf8');
    expect(text).toContain(
      "require('@algorandfoundation/react-native-falcon')"
    );
    expect(text).toMatch(/\baddressFromPQKey\b/);
    expect(text).toMatch(/\bfalconSelfTestHooks\b/);
  });

  it('only falconKeys.ts references the native module', () => {
    expect(hits(/@algorandfoundation\/react-native-falcon/)).toEqual([
      FALCON_KEYS,
    ]);
  });

  it('only falconKeys.ts may reference pq25WordMnemonicToSeed', () => {
    expect(subsetOf(hits(/\bpq25WordMnemonicToSeed\b/), [FALCON_KEYS])).toEqual(
      []
    );
  });

  it('addressFromPQKey stays in falconKeys.ts and the dev crypto self-test', () => {
    expect(
      subsetOf(hits(/\baddressFromPQKey\b/), [FALCON_KEYS, CRYPTO_SELF_TEST])
    ).toEqual([]);
  });

  it('the ungated self-test hooks are used only by selfTest.ts', () => {
    expect(hits(/\bfalconSelfTestHooks\b/)).toEqual(
      [FALCON_KEYS, SELF_TEST].sort()
    );
  });

  it('nothing derives an address from a signature', () => {
    expect(hits(/\baddressFromPQSig\b/)).toEqual([]);
  });

  it('nothing imports falcon-wasm', () => {
    expect(hits(/@algorandfoundation\/falcon-wasm/)).toEqual([]);
  });

  it('only saltScan.ts computes the salted-address hash', () => {
    expect(hits(/['"`]PQA['"`]|0x50,\s*0x51,\s*0x41\b/)).toEqual([SALT_SCAN]);
  });

  it('only saltScan.ts and falconKeys.ts mint the non-canonical brand', () => {
    expect(hits(/\bas\s+NonCanonicalPQAddress\b/)).toEqual(
      [FALCON_KEYS, SALT_SCAN].sort()
    );
  });

  it('of the modules that handle the brand, only the watch helper adds an account, and only a watch account', () => {
    const handlesBrand = hits(/\bNonCanonicalPQAddress\b/);
    expect(handlesBrand).toContain(WATCH_HELPER);
    const addsAccounts = handlesBrand.filter((file) =>
      /\b(addWatchAccount|importAuthAccount|createFalconAccount|importFalconAccount\w*|importStandardAccount|persistNewKeyedAccount)\s*\(/.test(
        fs.readFileSync(path.join(root, file), 'utf8')
      )
    );
    expect(addsAccounts).toEqual([WATCH_HELPER]);
    const helper = fs.readFileSync(path.join(root, WATCH_HELPER), 'utf8');
    expect(helper).toMatch(/\baddWatchAccount\s*\(/);
    expect(helper).not.toMatch(
      /\b(importAuthAccount|createFalconAccount|importFalconAccount\w*|importStandardAccount|buildRekeyTransaction|assertSignsAfterRekey|resolveSigningRoute|signTransaction)\b/
    );
  });
});
