/**
 * TASK-597: the incomplete-wipe message names what is left in plain words. A
 * wipe whose only unresolved names are library caches erased the wallet and
 * its keys; anything else keeps the generic "didn't finish" message.
 */
import { Alert, Platform } from 'react-native';
import {
  WIPE_CACHES_INCOMPLETE_NOTICE,
  WIPE_INCOMPLETE_NOTICE,
  WIPE_WEB_DATA_REMAINS,
  isCacheOnlyWipeFailure,
  showWipeIncompleteNotice,
  showWipeCompleteNotice,
  wipeIncompleteNotice,
} from '../notices';
import { WipeCachesIncompleteError, WipeIncompleteError } from '@/types/wallet';
import {
  installCoveredAlerts,
  resetCoveredAlertsForTests,
} from '@/utils/coveredAlerts';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';

describe('wipeIncompleteNotice', () => {
  test.each([
    [['cache:images']],
    [['cache:http']],
    [['cache:images', 'cache:http']],
  ])(
    'cache-only names %j say the wallet and its keys were erased, with no web-data sentence',
    (names) => {
      const notice = wipeIncompleteNotice(new WipeCachesIncompleteError(names));
      expect(notice.title).toBe(WIPE_CACHES_INCOMPLETE_NOTICE.title);
      expect(notice.body).toBe(WIPE_CACHES_INCOMPLETE_NOTICE.body);
      expect(notice.body).toMatch(/wallet and its keys/);
      expect(notice.body).not.toContain(WIPE_WEB_DATA_REMAINS);
      expect(notice.body).not.toMatch(/cache:/);
    }
  );

  test.each([[['cache:web-data']], [['cache:images', 'cache:web-data']]])(
    'cache-only names %j with the web data add the website sign-ins sentence',
    (names) => {
      const notice = wipeIncompleteNotice(new WipeCachesIncompleteError(names));
      expect(notice.title).toBe(WIPE_CACHES_INCOMPLETE_NOTICE.title);
      expect(notice.body).toBe(
        `${WIPE_CACHES_INCOMPLETE_NOTICE.body} ${WIPE_WEB_DATA_REMAINS}`
      );
      expect(notice.body).toMatch(/website sign-ins/i);
      expect(notice.body).not.toMatch(/cache:/);
    }
  );

  test.each([
    ['a key name', new WipeIncompleteError(['voi_wallet_pin'])],
    [
      'a key name alongside a cache',
      new WipeIncompleteError(['cache:web-data', 'voi_wallet_pin']),
    ],
    ['a file name', new WipeIncompleteError(['file:backups'])],
    ['no names', new WipeIncompleteError([])],
    ['another error', new Error('boom')],
    ['nothing', undefined],
  ])('%s gives the generic message', (_what, error) => {
    expect(wipeIncompleteNotice(error)).toEqual(WIPE_INCOMPLETE_NOTICE);
    expect(isCacheOnlyWipeFailure(error)).toBe(false);
  });

  test('isCacheOnlyWipeFailure decides by the error type, never by the names', () => {
    // A storage key a library named cache:* is still a storage failure.
    expect(
      isCacheOnlyWipeFailure(new WipeIncompleteError(['cache:http']))
    ).toBe(false);
    expect(
      isCacheOnlyWipeFailure(new WipeCachesIncompleteError(['cache:http']))
    ).toBe(true);
    expect(
      wipeIncompleteNotice(new WipeIncompleteError(['cache:web-data']))
    ).toEqual(WIPE_INCOMPLETE_NOTICE);
  });

  test('WipeCachesIncompleteError is a WipeIncompleteError with its own name', () => {
    const error = new WipeCachesIncompleteError(['cache:http']);
    expect(error).toBeInstanceOf(WipeIncompleteError);
    expect(error.name).toBe('WipeCachesIncompleteError');
    expect(error.keys).toEqual(['cache:http']);
  });

  test('showWipeIncompleteNotice shows the message chosen for the error', () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      showWipeIncompleteNotice(
        new WipeCachesIncompleteError(['cache:web-data'])
      );
      showWipeIncompleteNotice();
      expect(alert.mock.calls.map((call) => call.slice(0, 2))).toEqual([
        [
          WIPE_CACHES_INCOMPLETE_NOTICE.title,
          `${WIPE_CACHES_INCOMPLETE_NOTICE.body} ${WIPE_WEB_DATA_REMAINS}`,
        ],
        [WIPE_INCOMPLETE_NOTICE.title, WIPE_INCOMPLETE_NOTICE.body],
      ]);
    } finally {
      alert.mockRestore();
    }
  });
});

jest.mock('../restart', () => ({ restartAfterWipe: jest.fn(async () => {}) }));
import { restartAfterWipe } from '../restart';
describe('restart on acknowledgement', () => {
  afterEach(() => jest.restoreAllMocks());
  test.each(['complete', 'cache-only'])(
    '%s waits for OK and cannot be dismissed',
    (kind) => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      if (kind === 'complete') showWipeCompleteNotice();
      else
        showWipeIncompleteNotice(new WipeCachesIncompleteError(['cache:http']));
      expect(restartAfterWipe).not.toHaveBeenCalled();
      expect(alert.mock.calls[0][3]).toEqual({ cancelable: false });
      expect(alert.mock.calls[0][2]).toEqual([
        { text: 'OK', onPress: expect.any(Function) },
      ]);
      alert.mock.calls[0][2]?.[0].onPress?.();
      expect(restartAfterWipe).toHaveBeenCalledTimes(1);
    }
  );
  describe('while the lock cover is up', () => {
    let native: jest.SpyInstance<void, Parameters<typeof Alert.alert>>;
    beforeEach(() => {
      native = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      installCoveredAlerts();
      setCovered(true);
    });
    afterEach(() => {
      resetCoveredAlertsForTests();
      resetCoverForTests();
    });
    test('the complete notice shows, and OK restarts', () => {
      showWipeCompleteNotice();
      expect(native).toHaveBeenCalledTimes(1);
      native.mock.calls[0][2]?.[0].onPress?.();
      expect(restartAfterWipe).toHaveBeenCalledTimes(1);
    });
    test('the incomplete notice shows', () => {
      showWipeIncompleteNotice(new WipeIncompleteError(['storage']));
      expect(native).toHaveBeenCalledWith(
        WIPE_INCOMPLETE_NOTICE.title,
        WIPE_INCOMPLETE_NOTICE.body,
        [{ text: 'OK' }]
      );
    });
  });
  test('plain incomplete notice keeps the old shape and never restarts', () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    showWipeIncompleteNotice(new WipeIncompleteError(['storage']));
    expect(alert).toHaveBeenCalledWith(
      WIPE_INCOMPLETE_NOTICE.title,
      WIPE_INCOMPLETE_NOTICE.body,
      [{ text: 'OK' }]
    );
    expect(restartAfterWipe).not.toHaveBeenCalled();
  });
  test('web acknowledges only after window.alert returns', () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    const alert = jest.fn(() => {
      expect(restartAfterWipe).not.toHaveBeenCalled();
    });
    const previous = Object.getOwnPropertyDescriptor(window, 'alert');
    Object.defineProperty(window, 'alert', {
      configurable: true,
      value: alert,
    });
    try {
      showWipeCompleteNotice();
      expect(alert).toHaveBeenCalledTimes(1);
      expect(restartAfterWipe).toHaveBeenCalledTimes(1);
    } finally {
      if (previous) Object.defineProperty(window, 'alert', previous);
      else Reflect.deleteProperty(window, 'alert');
    }
  });
});
