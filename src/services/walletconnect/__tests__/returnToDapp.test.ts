import { BackHandler, Linking } from 'react-native';
import { runWipeResets } from '@/services/wipe/gate';
import type { RequestRef } from '../requestCoordinator';
import {
  RequestQueue,
  type QueueCoordinator,
  type QueueResult,
} from '../requestQueue';
import {
  arrivedByLink,
  bindProposalToLink,
  clearLinkMarks,
  noteOsLink,
  noteSelfOpenedLink,
  performReturn,
  returnPlan,
  returnSchemeOf,
} from '../returnToDapp';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const PAIRING_TOPIC =
  '7f6e504bfad60b485450578e05678ed3e8e8c4751d3c6160be17160d63ec90f9';
const PAIRING = `wc:${PAIRING_TOPIC}@2?relay-protocol=irn&symKey=587d5484ce2a2a6ee3ba1962fdd7e8588e06200c46823bd18fbd67def96ad303`;

const requestRef = (
  topic: string,
  version: 1 | 2 = 2,
  id: number | string = 1
): RequestRef => ({
  version,
  kind: 'request',
  topic,
  id,
});
const proposalRef = (
  topic: string,
  version: 1 | 2 = 2,
  id: number | string = 1
): RequestRef => ({
  version,
  kind: 'proposal',
  topic,
  id,
});

beforeEach(() => clearLinkMarks());
afterEach(() => jest.restoreAllMocks());

describe('returnSchemeOf', () => {
  it('reads the lowercased scheme alone from a native link', () => {
    expect(returnSchemeOf('MyDapp://pay/X?a=1')).toBe('mydapp');
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a number', 42],
    ['an object', { native: 'mydapp://' }],
    ['empty', ''],
    ['javascript', 'javascript:alert(1)'],
    ['javascript with slashes', 'javascript://alert(1)'],
    ['data', 'data:text/html,x'],
    ['data with slashes', 'data://x'],
    ['file', 'file:///etc/passwd'],
    ['intent', 'intent://x#Intent;end'],
    ['content', 'content://x'],
    ['https', 'https://x'],
    ['http', 'http://x'],
    ['no slashes', 'mydapp:'],
    ['a space', 'my dapp://'],
    ['a bidi override', '\u202emydapp://'],
    ['a one-letter scheme', 'x://'],
    ['a 33-character scheme', `${'a'.repeat(33)}://`],
    ['itms-apps', 'itms-apps://x'],
    ['itms-services', 'itms-services://x'],
    ['x-apple', 'x-apple-health://x'],
    ['wc', 'wc:'],
    ['wc with slashes', 'wc://'],
    ['voi', 'voi://'],
    ['VOI uppercase', 'VOI://'],
    ['algorand', 'algorand://A'],
    ['perawallet', 'perawallet://'],
    ['perawallet-wc', 'perawallet-wc://'],
    ['web+algorand', 'web+algorand://'],
    ['the bundle id', 'com.voinetwork.wallet://'],
    ['the dev bundle id', 'com.voinetwork.wallet.dev://'],
    ['the dev-client scheme', 'exp+voi-wallet://'],
    ['tel', 'tel://123'],
    ['app-settings', 'app-settings://'],
    ['oversized', `mydapp://${'a'.repeat(504)}`],
    ['a non-ASCII character', 'mydapp://é'],
    ['a leading digit', '1dapp://'],
  ])('refuses %s', (_name, native) => {
    expect(returnSchemeOf(native)).toBeNull();
  });

  it('accepts a 32-character scheme and a 512-character link', () => {
    expect(returnSchemeOf(`${'a'.repeat(32)}://`)).toBe('a'.repeat(32));
    const long = `mydapp://${'a'.repeat(503)}`;
    expect(long).toHaveLength(512);
    expect(returnSchemeOf(long)).toBe('mydapp');
  });
});

describe("every scheme the app's own config registers is refused", () => {
  type Config = {
    expo: {
      slug: string;
      scheme?: string | string[];
      ios: {
        bundleIdentifier: string;
        infoPlist?: {
          CFBundleURLTypes?: { CFBundleURLSchemes?: string[] }[];
        };
      };
      android: {
        package: string;
        intentFilters?: {
          data?: { scheme?: string } | { scheme?: string }[];
        }[];
      };
    };
  };

  const loadConfig = (variant: string | undefined): Config['expo'] => {
    const previous = process.env.APP_VARIANT;
    if (variant === undefined) delete process.env.APP_VARIANT;
    else process.env.APP_VARIANT = variant;
    let config!: Config;
    try {
      jest.isolateModules(() => {
        config = require('../../../../app.config.js').default as Config;
      });
    } finally {
      if (previous === undefined) delete process.env.APP_VARIANT;
      else process.env.APP_VARIANT = previous;
    }
    return config.expo;
  };

  const schemesOf = (expo: Config['expo']): string[] => {
    const schemes: string[] = [];
    if (expo.scheme) schemes.push(...[expo.scheme].flat());
    schemes.push(`exp+${expo.slug}`);
    for (const type of expo.ios.infoPlist?.CFBundleURLTypes ?? []) {
      schemes.push(...(type.CFBundleURLSchemes ?? []));
    }
    for (const filter of expo.android.intentFilters ?? []) {
      for (const data of [filter.data ?? []].flat()) {
        if (data.scheme) schemes.push(data.scheme);
      }
    }
    schemes.push(expo.ios.bundleIdentifier, expo.android.package);
    return schemes;
  };

  const schemes = [
    ...new Set([
      ...schemesOf(loadConfig(undefined)),
      ...schemesOf(loadConfig('development')),
    ]),
  ];

  it('finds the schemes it guards', () => {
    expect(schemes).toEqual(
      expect.arrayContaining([
        'voi',
        'wc',
        'https',
        'exp+voi-wallet',
        'com.voinetwork.wallet',
        'com.voinetwork.wallet.dev',
      ])
    );
  });

  it.each(schemes)('%s', (scheme) => {
    expect(returnSchemeOf(`${scheme}://`)).toBeNull();
    expect(returnSchemeOf(`${scheme.toUpperCase()}://x`)).toBeNull();
  });
});

describe('link marks', () => {
  const REQUEST_LINK = 'wc:abc@2/wc?requestId=1&sessionTopic=sessiona';

  it('a request link marks its session and request id together', () => {
    noteOsLink(REQUEST_LINK);
    expect(arrivedByLink(requestRef('sessiona'))).toBe(true);
    expect(arrivedByLink(requestRef('sessionb'))).toBe(false);
  });

  it('another request on the marked session is not marked', () => {
    noteOsLink(REQUEST_LINK);
    expect(arrivedByLink(requestRef('sessiona', 2, 2))).toBe(false);
    expect(arrivedByLink(requestRef('sessiona', 2, 11))).toBe(false);
    expect(arrivedByLink(requestRef('sessiona', 2, 1))).toBe(true);
  });

  it('matches a request id by its decimal text', () => {
    noteOsLink('wc:abc@2/wc?requestId=1733000000000123&sessionTopic=sessiona');
    expect(arrivedByLink(requestRef('sessiona', 2, 1733000000000123))).toBe(
      true
    );
    expect(arrivedByLink(requestRef('sessiona', 2, '1733000000000123'))).toBe(
      true
    );
  });

  it.each([
    ['no requestId', 'wc:abc@2/wc?sessionTopic=sessiona'],
    ['an empty requestId', 'wc:abc@2/wc?requestId=&sessionTopic=sessiona'],
    ['no sessionTopic', 'wc:abc@2/wc?requestId=1'],
    ['voi://wc with no requestId', 'voi://wc?sessionTopic=sessiona'],
  ])('a request link with %s marks nothing', (_name, url) => {
    noteOsLink(url);
    expect(arrivedByLink(requestRef('sessiona'))).toBe(false);
    expect(arrivedByLink(requestRef(''))).toBe(false);
  });

  it.each([
    'voi://wc?requestId=1&sessionTopic=sessiona',
    'https://www.getvoi.app/wc?requestId=1&sessionTopic=sessiona',
  ])('the wrapped request link %s marks its request', (url) => {
    noteOsLink(url);
    expect(arrivedByLink(requestRef('sessiona'))).toBe(true);
    expect(arrivedByLink(requestRef('sessiona', 2, 2))).toBe(false);
  });

  it.each([
    ['bare', PAIRING],
    [
      'voi://connect?wc_uri=',
      `voi://connect?wc_uri=${encodeURIComponent(PAIRING)}`,
    ],
    ['voi://wc?uri=', `voi://wc?uri=${encodeURIComponent(PAIRING)}`],
    [
      'https://www.getvoi.app/wc?uri=',
      `https://www.getvoi.app/wc?uri=${encodeURIComponent(PAIRING)}`,
    ],
  ])('a %s pairing link marks its pairing topic', (_name, url) => {
    noteOsLink(url);
    bindProposalToLink(proposalRef(PAIRING_TOPIC));
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC))).toBe(true);
    expect(arrivedByLink(requestRef(PAIRING_TOPIC))).toBe(false);
  });

  it.each([
    ['a payment link', 'voi://ADDRESS?amount=1'],
    ['a bare wake link', 'wc:'],
    ['voi://wc alone', 'voi://wc'],
    [
      'another host',
      `https://evil.example/wc?uri=${encodeURIComponent(PAIRING)}`,
    ],
    ['a malformed wc uri', 'wc:garbage'],
    ['a non-string', 42],
    ['undefined', undefined],
    ['a malformed universal link', 'https://'],
    ['a broken escape', 'https://www.getvoi.app/wc?uri=%E0%A4%A'],
  ])('%s marks nothing and never throws', (_name, url) => {
    expect(() => noteOsLink(url)).not.toThrow();
    bindProposalToLink(proposalRef(PAIRING_TOPIC));
    bindProposalToLink(proposalRef('garbage'));
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC))).toBe(false);
    expect(arrivedByLink(proposalRef('garbage'))).toBe(false);
    expect(arrivedByLink(requestRef('garbage'))).toBe(false);
  });

  it('a v1 ref never reads as arrived by link', () => {
    noteOsLink(REQUEST_LINK);
    noteOsLink(PAIRING);
    bindProposalToLink(proposalRef(PAIRING_TOPIC, 1));
    expect(arrivedByLink(requestRef('sessiona', 1))).toBe(false);
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC, 1))).toBe(false);
  });

  it('a wipe clears the marks', () => {
    noteOsLink(REQUEST_LINK);
    noteOsLink(PAIRING);
    runWipeResets();
    bindProposalToLink(proposalRef(PAIRING_TOPIC));
    expect(arrivedByLink(requestRef('sessiona'))).toBe(false);
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC))).toBe(false);
  });

  it('a wipe clears a proposal already bound to its link', () => {
    noteOsLink(PAIRING);
    bindProposalToLink(proposalRef(PAIRING_TOPIC));
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC))).toBe(true);
    runWipeResets();
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC))).toBe(false);
  });

  it('the 65th request mark evicts the first', () => {
    for (let i = 0; i < 65; i++) {
      noteOsLink(`wc:abc@2/wc?requestId=${i}&sessionTopic=s${i}`);
    }
    expect(arrivedByLink(requestRef('s0', 2, 0))).toBe(false);
    expect(arrivedByLink(requestRef('s1', 2, 1))).toBe(true);
    expect(arrivedByLink(requestRef('s64', 2, 64))).toBe(true);
  });
});

describe('a pairing link brings one proposal', () => {
  it('a marked pairing alone offers nothing until a proposal is bound to it', () => {
    noteOsLink(PAIRING);
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC))).toBe(false);
  });

  it('the first proposal admitted on a linked pairing is offered', () => {
    noteOsLink(PAIRING);
    bindProposalToLink(proposalRef(PAIRING_TOPIC, 2, 7));
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC, 2, 7))).toBe(true);
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC, 2, '7'))).toBe(true);
  });

  it('a later proposal on the same pairing (a reconnect) is not offered', () => {
    noteOsLink(PAIRING);
    bindProposalToLink(proposalRef(PAIRING_TOPIC, 2, 7));
    bindProposalToLink(proposalRef(PAIRING_TOPIC, 2, 8));
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC, 2, 7))).toBe(true);
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC, 2, 8))).toBe(false);
  });

  it('a proposal admitted with no pairing mark is not offered', () => {
    bindProposalToLink(proposalRef(PAIRING_TOPIC, 2, 7));
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC, 2, 7))).toBe(false);
    // A pairing link after that admission does not reach back to it.
    noteOsLink(PAIRING);
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC, 2, 7))).toBe(false);
  });

  it('only a v2 proposal binds, and only on its own pairing', () => {
    noteOsLink(PAIRING);
    bindProposalToLink(proposalRef(PAIRING_TOPIC, 1, 7));
    bindProposalToLink(requestRef(PAIRING_TOPIC, 2, 7));
    bindProposalToLink(proposalRef('another-pairing', 2, 7));
    bindProposalToLink(null as unknown as RequestRef);
    // The pairing mark is still there for the v2 proposal on it.
    bindProposalToLink(proposalRef(PAIRING_TOPIC, 2, 9));
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC, 2, 9))).toBe(true);
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC, 1, 7))).toBe(false);
    expect(arrivedByLink(requestRef(PAIRING_TOPIC, 2, 7))).toBe(false);
    expect(arrivedByLink(proposalRef('another-pairing', 2, 7))).toBe(false);
  });

  it('a second link for the pairing brings one more proposal', () => {
    noteOsLink(PAIRING);
    bindProposalToLink(proposalRef(PAIRING_TOPIC, 2, 7));
    noteOsLink(PAIRING);
    bindProposalToLink(proposalRef(PAIRING_TOPIC, 2, 8));
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC, 2, 8))).toBe(true);
  });

  it('a proposal mark is not a request mark', () => {
    noteOsLink(PAIRING);
    bindProposalToLink(proposalRef(PAIRING_TOPIC, 2, 7));
    expect(arrivedByLink(requestRef(PAIRING_TOPIC, 2, 7))).toBe(false);
  });
});

describe('links the wallet opened itself', () => {
  const REQUEST_LINK = 'wc:abc@2/wc?requestId=1&sessionTopic=sessiona';
  let now: number;

  beforeEach(() => {
    now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });

  it('a link the wallet opened marks nothing when the OS hands it back', () => {
    noteSelfOpenedLink(REQUEST_LINK);
    noteOsLink(REQUEST_LINK);
    expect(arrivedByLink(requestRef('sessiona'))).toBe(false);
  });

  it('a pairing link the wallet opened marks nothing', () => {
    const url = `voi://wc?uri=${encodeURIComponent(PAIRING)}`;
    noteSelfOpenedLink(url);
    noteOsLink(url);
    bindProposalToLink(proposalRef(PAIRING_TOPIC));
    expect(arrivedByLink(proposalRef(PAIRING_TOPIC))).toBe(false);
  });

  it('a different link still marks', () => {
    noteSelfOpenedLink(REQUEST_LINK);
    noteOsLink('wc:abc@2/wc?requestId=2&sessionTopic=sessiona');
    expect(arrivedByLink(requestRef('sessiona', 2, 2))).toBe(true);
  });

  it('is matched once: the same link delivered again marks', () => {
    noteSelfOpenedLink(REQUEST_LINK);
    noteOsLink(REQUEST_LINK);
    noteOsLink(REQUEST_LINK);
    expect(arrivedByLink(requestRef('sessiona'))).toBe(true);
  });

  it('suppresses for 60 seconds, not longer', () => {
    noteSelfOpenedLink(REQUEST_LINK);
    now += 60_000;
    noteOsLink(REQUEST_LINK);
    expect(arrivedByLink(requestRef('sessiona'))).toBe(false);

    noteSelfOpenedLink(REQUEST_LINK);
    now += 60_001;
    noteOsLink(REQUEST_LINK);
    expect(arrivedByLink(requestRef('sessiona'))).toBe(true);
  });

  it('keeps the 8 most recent links', () => {
    noteSelfOpenedLink(REQUEST_LINK);
    for (let i = 0; i < 8; i++) noteSelfOpenedLink(`https://x.example/${i}`);
    noteOsLink(REQUEST_LINK);
    expect(arrivedByLink(requestRef('sessiona'))).toBe(true);
  });

  it('a wipe forgets them', () => {
    noteSelfOpenedLink(REQUEST_LINK);
    runWipeResets();
    noteOsLink(REQUEST_LINK);
    expect(arrivedByLink(requestRef('sessiona'))).toBe(true);
  });

  it('never throws on a non-string', () => {
    expect(() => noteSelfOpenedLink(undefined)).not.toThrow();
    expect(() => noteSelfOpenedLink(42)).not.toThrow();
  });
});

describe('returnPlan', () => {
  const result = (returnScheme?: string, version: 1 | 2 = 2): QueueResult => ({
    ref: requestRef('t', version),
    title: 'Transaction signed',
    tone: 'success',
    dapp: { name: 'Sample dApp', ...(returnScheme ? { returnScheme } : {}) },
  });

  it.each([
    [
      'android, arrived, none waiting',
      result(),
      0,
      'android',
      true,
      { kind: 'background' },
    ],
    ['android, one waiting', result(), 1, 'android', true, null],
    ['android, not arrived', result(), 0, 'android', false, null],
    [
      'ios with a scheme',
      result('mydapp'),
      0,
      'ios',
      true,
      { kind: 'open', scheme: 'mydapp' },
    ],
    ['ios with no scheme', result(), 0, 'ios', true, { kind: 'hint' }],
    [
      'ios with a denied scheme',
      result('voi'),
      0,
      'ios',
      true,
      { kind: 'hint' },
    ],
    ['ios, one waiting', result('mydapp'), 1, 'ios', true, null],
    ['ios, not arrived', result('mydapp'), 0, 'ios', false, null],
    ['web', result('mydapp'), 0, 'web', true, null],
    ['a v1 result', result('mydapp', 1), 0, 'ios', true, null],
    ['no result', null, 0, 'android', true, null],
  ] as const)('%s', (_name, input, waiting, os, arrived, expected) => {
    expect(returnPlan(input, waiting, os, arrived)).toEqual(expected);
  });
});

describe('performReturn', () => {
  const coordinator: QueueCoordinator = {
    isOpen: () => true,
    subscribe: () => () => {},
  };
  const ref = requestRef('t');
  let queue: RequestQueue;
  let exitApp: jest.SpyInstance;
  let openURL: jest.SpyInstance;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    queue = new RequestQueue({ coordinator });
    queue.push({ ref, payload: {}, firstSeenMs: 0 });
    queue.finish(ref, { title: 'Transaction signed', tone: 'success' });
    exitApp = jest.spyOn(BackHandler, 'exitApp').mockImplementation(() => {});
    openURL = jest
      .spyOn(Linking, 'openURL')
      .mockResolvedValue(undefined as never);
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('android clears the card and moves the wallet back once, opening nothing', async () => {
    expect(await performReturn({ kind: 'background' }, ref, queue)).toBe(
      'done'
    );
    expect(queue.getSnapshot().result).toBeNull();
    expect(exitApp).toHaveBeenCalledTimes(1);
    expect(openURL).not.toHaveBeenCalled();
  });

  it('ios opens exactly the scheme, then clears the card', async () => {
    let resultWhenOpened: unknown = 'unset';
    openURL.mockImplementation(async () => {
      resultWhenOpened = queue.getSnapshot().result;
    });
    expect(
      await performReturn({ kind: 'open', scheme: 'mydapp' }, ref, queue)
    ).toBe('done');
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(openURL).toHaveBeenCalledWith('mydapp://');
    expect(resultWhenOpened).not.toBeNull();
    expect(queue.getSnapshot().result).toBeNull();
    expect(exitApp).not.toHaveBeenCalled();
  });

  it('ios re-checks the scheme when tapped and opens nothing it would refuse', async () => {
    expect(
      await performReturn({ kind: 'open', scheme: 'voi' }, ref, queue)
    ).toBe('failed');
    expect(openURL).not.toHaveBeenCalled();
    expect(queue.getSnapshot().result).not.toBeNull();
  });

  it('ios: a refused open keeps the card and warns with fixed text only', async () => {
    openURL.mockRejectedValue(
      new Error('Unable to open URL: mydapp://, no handler')
    );
    expect(
      await performReturn({ kind: 'open', scheme: 'mydapp' }, ref, queue)
    ).toBe('failed');
    expect(queue.getSnapshot().result).not.toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    const text = JSON.stringify(warn.mock.calls);
    expect(text).not.toContain('mydapp');
    expect(text).not.toContain('://');
  });

  it('ios: a request that arrives while the open is pending keeps the card', async () => {
    const other = requestRef('t2');
    openURL.mockImplementation(async () => {
      queue.push({ ref: other, payload: {}, firstSeenMs: 0 });
    });
    await performReturn({ kind: 'open', scheme: 'mydapp' }, ref, queue);
    expect(queue.getSnapshot().result?.ref).toEqual(ref);
    expect(queue.getSnapshot().waiting).toHaveLength(1);
  });

  it('with a request waiting it does nothing and tells the host to move on', async () => {
    queue.push({ ref: requestRef('t2'), payload: {}, firstSeenMs: 0 });
    expect(await performReturn({ kind: 'background' }, ref, queue)).toBe(
      'skipped'
    );
    expect(exitApp).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
    expect(queue.getSnapshot().result).not.toBeNull();
  });

  it('android does not move back for a card that is no longer shown', async () => {
    queue.dismissResult();
    await performReturn({ kind: 'background' }, ref, queue);
    expect(exitApp).not.toHaveBeenCalled();
  });
});
