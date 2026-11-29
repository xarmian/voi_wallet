/**
 * TASK-597: the incomplete-wipe message names what is left in plain words. A
 * wipe whose only unresolved names are library caches erased the wallet and
 * its keys; anything else keeps the generic "didn't finish" message.
 */
import { Alert } from 'react-native';
import {
  WIPE_CACHES_INCOMPLETE_NOTICE,
  WIPE_INCOMPLETE_NOTICE,
  WIPE_WEB_DATA_REMAINS,
  isCacheOnlyWipeFailure,
  showWipeIncompleteNotice,
  wipeIncompleteNotice,
} from '../notices';
import { WipeIncompleteError } from '@/types/wallet';

describe('wipeIncompleteNotice', () => {
  test.each([
    [['cache:images']],
    [['cache:http']],
    [['cache:images', 'cache:http']],
  ])(
    'cache-only names %j say the wallet and its keys were erased, with no web-data sentence',
    (names) => {
      const notice = wipeIncompleteNotice(new WipeIncompleteError(names));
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
      const notice = wipeIncompleteNotice(new WipeIncompleteError(names));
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

  test('isCacheOnlyWipeFailure is true only for cache-only names', () => {
    expect(
      isCacheOnlyWipeFailure(new WipeIncompleteError(['cache:web-data']))
    ).toBe(true);
  });

  test('showWipeIncompleteNotice shows the message chosen for the error', () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      showWipeIncompleteNotice(new WipeIncompleteError(['cache:web-data']));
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
