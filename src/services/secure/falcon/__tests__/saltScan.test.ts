/**
 * The read-only salt scan: candidate addresses for one Falcon public key at
 * the salts other than its canonical one, byte-exact with go-algorand's
 * salted-address rule, looked up on Voi and Algorand with bounded
 * concurrency, a time box and cancellation. Anything short of a full run is
 * "incomplete", never "nothing found".
 *
 * SECURITY NOTE: every key here is a public test value (go-algorand known
 * answers and the cross-checked fixtures); never fund any of them.
 */
jest.mock('@/services/network', () => ({ NetworkService: {} }));

import algosdk from 'algosdk';
import * as falconNative from '@algorandfoundation/react-native-falcon';
import { NetworkId } from '@/types/network';
import type { AccountStateFacts } from '@/services/wallet/accountState';
import {
  runSaltScan,
  saltedAddress,
  saltedAddressPreimage,
  saltScanCandidates,
  saltScanSummary,
  type SaltScanOptions,
} from '../saltScan';
import { fromHex, kat } from './falconFixtures';

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;

const EMPTY: AccountStateFacts = {
  amount: 0n,
  totalAssetsOptedIn: 0,
  totalAppsOptedIn: 0,
  totalCreatedAssets: 0,
  totalCreatedApps: 0,
};
const FUNDED: AccountStateFacts = { ...EMPTY, amount: 1_000_000n };

/** go-algorand FalconSeed: 32 bytes, first byte set, raw into keygen. */
function goKey(firstSeedByte: number): Uint8Array {
  const seed = new Uint8Array(32);
  seed[0] = firstSeedByte;
  const { publicKey, privateKey } = falconNative.falcon1024.generateKey(seed);
  privateKey.fill(0);
  return publicKey;
}

// salted_address_test.go TestSaltedAddressKnownAnswers, falcon-1024 table.
const GO_KNOWN_ANSWERS: [string, number, number, string, boolean][] = [
  [
    'zero salt',
    3,
    0,
    'KJGJA2DTCQH6LT2I2OH2YO5GIIBFC6JHX5O6UPA5ZZ5ZURFT3LHKMTRCEM',
    true,
  ],
  [
    'nonzero salt',
    1,
    1,
    'GYBWVYVQIQF6CO7BUMG4UQ66DQYHASFOCA2P7PBYOIPKGWUZIBX4KA3TP4',
    true,
  ],
  [
    'max salt',
    0,
    255,
    'YJFADDEP6Z3WAWY6ZMLN6MF4T4NK3BXKCVLPCYB6C4SQHE76LLQSZ5JG7Q',
    true,
  ],
  [
    'different seed',
    2,
    2,
    'II4DO6IIP3EAEQMWJEOLOUU3VBRVCH3WF4MX6UCRUD36DOQJ3YSHA2DV5A',
    true,
  ],
  [
    'max seed and salt',
    255,
    255,
    '3JXWI6BYYEO6WO6M7TC4SOZAZUWAD4RQO5GJ2ED6MYIEVVLOVJOETMGG4A',
    true,
  ],
  [
    'on-curve address',
    1,
    0,
    'FLX4VRWXQ65HD5G5BI2EPHJWMERHA2EBBQ7XMTZLATXH4XEOWPQSIYVIF4',
    false,
  ],
];

const vector2 = kat.vectors.find((v) => v.id === 2)!;
const PK = fromHex(vector2.falconPublicKey);
const CANONICAL = vector2.salt; // 5

/** A time box no other timer uses, which holdTimeBox holds. */
const TIME_BOX_MS = 987_654;

/**
 * Holds the scan's time box (the setTimeout of `ms`) until `fire()`, so a
 * test ends it at a chosen point however slow the machine; other timers run.
 */
function holdTimeBox(ms: number) {
  const realSetTimeout = global.setTimeout;
  let held: (() => void) | undefined;
  const spy = jest.spyOn(global, 'setTimeout').mockImplementation(((
    callback: () => void,
    delay?: number
  ) => {
    if (delay === ms) {
      held = callback;
      return realSetTimeout(() => {}, 0);
    }
    return realSetTimeout(callback, delay);
  }) as never);
  return {
    fire: () => held!(),
    restore: () => spy.mockRestore(),
  };
}

function scan(overrides: Partial<SaltScanOptions> = {}) {
  return runSaltScan({
    publicKey: PK,
    canonicalSalt: CANONICAL,
    lookup: async () => EMPTY,
    ...overrides,
  });
}

describe('salted address', () => {
  it('the preimage is "PQA" || "f1" || salt || pk', () => {
    expect([
      ...saltedAddressPreimage(new Uint8Array([0xab, 0xcd, 0xef]), 0x7f),
    ]).toEqual([0x50, 0x51, 0x41, 0x66, 0x31, 0x7f, 0xab, 0xcd, 0xef]);
  });

  it.each(GO_KNOWN_ANSWERS)(
    'go-algorand known answer: %s',
    (_name, seedByte, salt, expected, offCurve) => {
      const got = saltedAddress(goKey(seedByte), salt);
      expect(got.address).toBe(expected);
      expect(got.offCurve).toBe(offCurve);
    }
  );

  it('the canonical salt of a fixture key reproduces its address', () => {
    for (const v of kat.vectors) {
      expect(saltedAddress(fromHex(v.falconPublicKey), v.salt).address).toBe(
        v.falconAddress
      );
    }
  });
});

describe('candidates', () => {
  it('skips the canonical salt and every on-curve salt', async () => {
    const candidates = await saltScanCandidates(PK, CANONICAL);
    const salts = candidates.map((c) => c.salt);
    expect(salts).not.toContain(CANONICAL);
    for (let salt = 0; salt < 256; salt++) {
      if (salt === CANONICAL) continue;
      const { offCurve, address } = saltedAddress(PK, salt);
      expect(salts.includes(salt)).toBe(offCurve);
      if (offCurve) {
        expect(candidates.find((c) => c.salt === salt)!.address).toBe(address);
      }
    }
    for (const c of candidates) {
      expect(
        algosdk.couldBeCurvePoint(algosdk.decodeAddress(c.address).publicKey)
      ).toBe(false);
    }
  });

  it('gives exactly 118 candidates for the self-test key', async () => {
    expect(await saltScanCandidates(PK, CANONICAL)).toHaveLength(118);
  });

  it('yields to the event loop between chunks of 8', async () => {
    let ticks = 0;
    let running = true;
    const tick = () => {
      if (!running) return;
      ticks++;
      setTimeout(tick, 0);
    };
    setTimeout(tick, 0);
    await saltScanCandidates(PK, CANONICAL);
    running = false;
    // 255 salts in chunks of 8 is 32 chunks: the timer ran between them.
    expect(ticks).toBeGreaterThanOrEqual(30);
  });
});

describe('runSaltScan', () => {
  it('looks up every candidate once per network and finds nothing on an empty chain', async () => {
    const seen: string[] = [];
    const result = await scan({
      lookup: async (address, networkId) => {
        seen.push(`${networkId}:${address}`);
        return EMPTY;
      },
    });
    expect(result.status).toBe('complete');
    expect(result.hits).toEqual([]);
    expect(result.candidateCount).toBe(118);
    expect(seen).toHaveLength(236);
    expect(new Set(seen).size).toBe(236);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('a candidate with state is a hit, with its network and salt', async () => {
    const candidates = await saltScanCandidates(PK, CANONICAL);
    const target = candidates[7];
    const result = await scan({
      lookup: async (address, networkId) =>
        address === target.address && networkId === ALGO ? FUNDED : EMPTY,
    });
    expect(result.status).toBe('complete');
    expect(result.hits).toEqual([
      { address: target.address, salt: target.salt, networkId: ALGO },
    ]);
    // The hit is a non-canonical address of the same key.
    expect(target.address).not.toBe(vector2.falconAddress);
  });

  it('keeps at most 4 requests in flight per network', async () => {
    const inFlight = { [VOI]: 0, [ALGO]: 0 } as Record<string, number>;
    const peak = { [VOI]: 0, [ALGO]: 0 } as Record<string, number>;
    const result = await scan({
      lookup: async (_address, networkId) => {
        inFlight[networkId]++;
        peak[networkId] = Math.max(peak[networkId], inFlight[networkId]);
        await new Promise((r) => setTimeout(r, 1));
        inFlight[networkId]--;
        return EMPTY;
      },
    });
    expect(result.status).toBe('complete');
    expect(peak[VOI]).toBe(4);
    expect(peak[ALGO]).toBe(4);
  });

  it('cancel stops further requests and reads "cancelled"', async () => {
    const controller = new AbortController();
    let calls = 0;
    const result = await scan({
      signal: controller.signal,
      lookup: async () => {
        calls++;
        if (calls === 10) controller.abort();
        await new Promise((r) => setTimeout(r, 1));
        return EMPTY;
      },
    });
    expect(result.status).toBe('cancelled');
    // At most the requests already in flight when it was cancelled.
    expect(calls).toBeLessThanOrEqual(10 + 8);
    const settled = calls;
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toBe(settled);
  });

  it('a cancel before the start makes no request', async () => {
    const controller = new AbortController();
    controller.abort();
    const lookup = jest.fn(async () => EMPTY);
    const result = await scan({ signal: controller.signal, lookup });
    expect(result.status).toBe('cancelled');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('one failed request makes the scan incomplete, even with no hits', async () => {
    let calls = 0;
    const result = await scan({
      lookup: async () => {
        calls++;
        if (calls === 3) throw new Error('503');
        return EMPTY;
      },
    });
    expect(result.status).toBe('incomplete');
    expect(result.hits).toEqual([]);
  });

  it('a failure keeps hits found before it, still incomplete', async () => {
    const candidates = await saltScanCandidates(PK, CANONICAL);
    const result = await scan({
      lookup: async (address, networkId) => {
        if (networkId === ALGO) throw new Error('offline');
        return address === candidates[0].address ? FUNDED : EMPTY;
      },
    });
    expect(result.status).toBe('incomplete');
    expect(result.hits.map((h) => h.address)).toEqual([candidates[0].address]);
  });

  it('the time box makes the scan incomplete', async () => {
    const result = await scan({
      timeoutMs: 20,
      lookup: () => new Promise<AccountStateFacts>(() => {}),
    });
    expect(result.status).toBe('incomplete');
    expect(result.hits).toEqual([]);
  });

  it('settled resolves only once the lookups in flight at the time box have settled', async () => {
    const timeBox = holdTimeBox(TIME_BOX_MS);
    try {
      const release: (() => void)[] = [];
      const lookup = jest.fn(
        () =>
          new Promise<AccountStateFacts>((resolve) => {
            release.push(() => resolve(EMPTY));
          })
      );
      const running = scan({ timeoutMs: TIME_BOX_MS, lookup });
      // 4 per network in flight, then the time box ends.
      for (let i = 0; i < 10_000 && release.length < 8; i++) {
        await new Promise((r) => setImmediate(r));
      }
      expect(release).toHaveLength(8);
      timeBox.fire();
      const result = await running;
      expect(result.status).toBe('incomplete');
      let settled = false;
      void result.settled!.then(() => {
        settled = true;
      });
      await new Promise((r) => setImmediate(r));
      expect(settled).toBe(false);
      release.forEach((r) => r());
      await result.settled;
      expect(settled).toBe(true);
      // Nothing started after the time box.
      expect(lookup).toHaveBeenCalledTimes(8);
    } finally {
      timeBox.restore();
    }
  });

  it('hits are typed with the non-canonical brand', async () => {
    const candidates = await saltScanCandidates(PK, CANONICAL);
    const result = await scan({
      lookup: async (address) =>
        address === candidates[0].address ? FUNDED : EMPTY,
    });
    // A compile-time check: the brand is required, a plain string is not one.
    const branded: (typeof result.hits)[number]['address'] =
      result.hits[0].address;
    // @ts-expect-error a plain string is not a NonCanonicalPQAddress
    const plain: typeof branded = 'NOT_BRANDED';
    expect(plain).toBe('NOT_BRANDED');
    expect(branded).toBe(candidates[0].address);
  });
});

describe('saltScanSummary', () => {
  it('sets completedAt only for a complete scan', () => {
    expect(
      saltScanSummary(
        { status: 'complete', hits: [], durationMs: 1200, candidateCount: 118 },
        1700
      )
    ).toEqual({
      completedAt: 1700,
      status: 'complete',
      hitCount: 0,
      durationMs: 1200,
    });
    for (const status of ['incomplete', 'cancelled'] as const) {
      const summary = saltScanSummary(
        { status, hits: [], durationMs: 5, candidateCount: 118 },
        1700
      );
      expect(summary).toEqual({ status, hitCount: 0, durationMs: 5 });
      expect(summary).not.toHaveProperty('completedAt');
    }
  });
});
