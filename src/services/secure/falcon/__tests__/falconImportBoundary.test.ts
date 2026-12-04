/**
 * Only falconKeys.ts touches the Falcon native module and the algosdk
 * post-quantum key and address primitives. Every other caller goes through
 * its gated API, so the self-test and zeroing cannot be bypassed.
 *
 * Only saltScan.ts computes the salted-address hash ("PQA" domain) itself,
 * and only saltScan.ts and falconKeys.ts mint the watch-only
 * NonCanonicalPQAddress brand. The only module that turns a branded address
 * into an account is the watch helper, and it calls addWatchAccount only.
 * The brand also rides inside other types (a scan hit, the Pera 7.1.0 offer,
 * the restore notice); every module naming one of them, or reading one from
 * the notice store or a parked resolution, is on a reviewed list, and only
 * the watch helper calls addWatchAccount.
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

  // The brand rides inside other types (a scan hit, the Pera 7.1.0 offer, the
  // notice, a resolution), so a module can hold a branded address without
  // ever spelling the brand. Every type that carries it, worked out from the
  // declarations, counts.
  it('the types that carry the brand are the known ones', () => {
    expect([...brandCarriers()].sort()).toEqual([...BRAND_CARRIERS].sort());
  });

  it('every module that names a brand-carrying type is on the allow list', () => {
    expect(namingCarriers()).toEqual(Object.keys(CARRIER_ALLOW_LIST).sort());
  });

  it('a module that reads the notice store or a parked resolution is on the allow list, naming no type', () => {
    const readers = hits(new RegExp(`\\b(${CARRIER_SOURCES.join('|')})\\b`));
    expect(readers).toContain('screens/onboarding/SecuritySetupScreen.tsx');
    expect(subsetOf(readers, Object.keys(CARRIER_ALLOW_LIST))).toEqual([]);
  });

  it('of those, only the watch helper and the reviewed ones call addWatchAccount', () => {
    expect(
      namingCarriers().filter((file) =>
        /\baddWatchAccount\s*\(/.test(read(file))
      )
    ).toEqual([WATCH_HELPER, ...Object.keys(OTHER_WATCH_ADDERS)].sort());
  });

  it('of those, the others that add accounts are the reviewed ones', () => {
    expect(
      namingCarriers().filter(
        (file) => file !== WATCH_HELPER && ADDS_ACCOUNT.test(read(file))
      )
    ).toEqual(Object.keys(ADDS_ACCOUNTS_ALLOWED).sort());
  });
});

const ADDS_ACCOUNT =
  /\b(addWatchAccount|importAuthAccount|createFalconAccount|importFalconAccount\w*|importStandardAccount|persistNewKeyedAccount)\s*\(/;

const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

/** Every top-level type or interface declaration: name -> its text. */
function typeDeclarations(): Map<string, string> {
  const out = new Map<string, string>();
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(
      /^(?:export\s+)?(?:interface|type)\s+(\w+)/gm
    )) {
      const rest = text.slice(m.index! + m[0].length);
      // It runs to the next line that starts a new top-level statement.
      const end = rest.search(/\n(?=[^\s})|\]])/);
      // Comments name types in prose; only the code counts.
      const body = (end === -1 ? rest : rest.slice(0, end))
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      out.set(m[1], `${out.get(m[1]) ?? ''}\n${body}`);
    }
  }
  return out;
}

/** The brand, and every declared type that mentions a carrier (fixpoint). */
function brandCarriers(): Set<string> {
  const declarations = typeDeclarations();
  const carriers = new Set(['NonCanonicalPQAddress']);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [name, body] of declarations) {
      if (carriers.has(name)) continue;
      if ([...carriers].some((c) => new RegExp(`\\b${c}\\b`).test(body))) {
        carriers.add(name);
        grew = true;
      }
    }
  }
  return carriers;
}

/**
 * What hands a module a carrier without it naming the type: the notice store
 * and the parked resolutions (the type is inferred from the return).
 */
const CARRIER_SOURCES = ['useRestoreNoticeStore', 'peekPhraseResolution'];

/** Modules that name a brand-carrying type or read one from a source. */
function namingCarriers(): string[] {
  const names = [...brandCarriers(), ...CARRIER_SOURCES].join('|');
  return hits(new RegExp(`\\b(${names})\\b`));
}

const BRAND_CARRIERS = [
  'NonCanonicalPQAddress',
  // saltScan.ts
  'SaltScanCandidate',
  'SaltScanHit',
  'SaltScanResult',
  // phraseResolve.ts
  'LegacyProbe',
  'PhraseResolution',
  'DerivedPostQuantum',
  // restoreNoticeStore.ts
  'LegacyOffer',
  'RestoreNoticeScan',
  'RestoreNotice',
  'RestoreNoticeState',
  // postQuantumRestore.ts
  'ImportResolvedPhraseInput',
  // postQuantumScan.ts
  'BackgroundScanDeps',
];

/** Modules that may name a brand-carrying type, and why. */
const CARRIER_ALLOW_LIST: Record<string, string> = {
  [FALCON_KEYS]: 'mints the Pera 7.1.0 address (derivePeraLegacyAddress)',
  [SALT_SCAN]: 'defines the brand; mints the scan candidates and hits',
  [WATCH_HELPER]: 'the only path to an account: a watch account',
  'services/wallet/phraseResolve.ts':
    'probes the Pera 7.1.0 address read-only and carries it in the resolution',
  'store/restoreNoticeStore.ts': 'holds the notice (hits, offer) in memory',
  'services/wallet/postQuantumRestore.ts':
    'hands scan hits and the Pera 7.1.0 address to the watch helper only (postQuantumRestore.test.ts pins it)',
  'services/wallet/postQuantumScan.ts':
    'records scan results in the notice; adds no account',
  'components/wallet/RestoreResultNotice.tsx':
    'shows the hits and the offer; adds them through postQuantumRestore.ts only',
  'screens/account/MnemonicImportScreen.tsx':
    'passes the resolution, whole, to importResolvedPhrase',
  'screens/onboarding/SecuritySetupScreen.tsx':
    'reads the parked resolution (peekPhraseResolution) and passes it, whole, to importResolvedPhrase',
};

/** Modules that name a carrier and add accounts, and why that's safe. */
const ADDS_ACCOUNTS_ALLOWED: Record<string, string> = {
  'services/wallet/postQuantumRestore.ts':
    'importAuthAccount takes the accounts rekeyed to F (canonical, from discovery), never a hit or the Pera address',
  'screens/account/MnemonicImportScreen.tsx':
    "importFalconAccount takes the phrase, which derives the canonical F; it never reads the resolution's Pera address",
  'screens/onboarding/SecuritySetupScreen.tsx':
    "importStandardAccount and importFalconAccountFromMnemonic take the phrase (the canonical A and F); addWatchAccount takes a scanned QR's or the watch flow's addresses from the route; none reads the resolution",
};

/**
 * Modules holding a carrier that also call addWatchAccount, besides the watch
 * helper, and why none passes it a branded address.
 */
const OTHER_WATCH_ADDERS: Record<string, string> = {
  'screens/onboarding/SecuritySetupScreen.tsx':
    'adds the watch accounts of a scanned QR or the watch flow, from the route params; the resolution it holds goes whole to importResolvedPhrase',
};
