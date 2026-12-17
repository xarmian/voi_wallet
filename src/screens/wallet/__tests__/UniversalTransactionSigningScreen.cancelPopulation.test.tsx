jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import { activateApproval } from './helpers/activateApproval';
import {
  setupOutcomeHarness,
  openOutcome,
  lapse,
  texts,
  key,
  inside,
  reviewGrant,
  SessionKeyVault,
  act,
  fireEvent,
  waitFor,
} from './helpers/reviewOutcomeHarness';
import { LedgerUserRejectedError } from '@/types/wallet';

setupOutcomeHarness();
const callbackRegistry: typeof import('@/services/navigation/callbackRegistry') = require('@/services/navigation/callbackRegistry');
// The caller that owns the request: an ended request's text goes to it.
let onEnd: jest.Mock;
beforeEach(() => {
  onEnd = jest.fn(async () => {});
  jest
    .spyOn(callbackRegistry, 'getNavigationCallbacks')
    .mockReturnValue({ onEnd });
});

// Only requests holding a review capability are in this population.
// L = locked review sitting; U = unlocked wallet WITH A MINTED GRANT.
// Cancel and a lapse abort the Ledger loop before its next entry.
// For software, the pre-parallel check sees Cancel and cleanup, not a lapse.
// A software lapse only withholds delivery via onComplete's grant re-check;
// the window between pauseIdle and the parallel branch is not covered.
const routes = [
  'modalCancel',
  'systemClose',
  'screenLeave',
  'listenerLapse',
  'lock',
  'background',
  'rotation',
  'cleanup',
  'replacement',
  'deviceReject',
] as const;

// REGRESSION: the existing entered-signer routes retain their bounds and outcomes.
// Use the real batch loop for both Ledger and software paths.
it.each(
  routes.flatMap((route) =>
    (route === 'deviceReject' ? [true] : [true, false]).flatMap((ledger) =>
      [true, false].map((locked) => ({
        route,
        ledger,
        locked,
        caseName:
          !ledger && ['modalCancel', 'systemClose'].includes(route)
            ? `softwareNoCancelInSigningDeliversNormally:${route}`
            : `cancelPopulation:${route}`,
      }))
    )
  )
)(
  '$caseName:batch:ledger=$ledger:locked=$locked',
  async ({ route, ledger, locked }) => {
    const h = await openOutcome({
      locked,
      ledger,
      realSigner: true,
      entries: 3,
      sign: ledger,
    });
    const releases: ((bytes: Uint8Array) => void)[] = [];
    let reject!: (error: Error) => void;
    // Software signing starts from the modal effect, so install the deferred
    // leaf before opening its modal by starting in review for that path.
    if (!ledger && h.deviceSign.mock.calls.length > 0)
      throw new Error('software leaf must be installed before signer entry');
    h.deviceSign.mockImplementation(
      () =>
        new Promise<Uint8Array>((resolve, fail) => {
          releases.push(resolve);
          reject = fail;
        })
    );
    if (ledger) await h.ready();
    else await activateApproval(h.signButton());
    await waitFor(() =>
      expect(h.deviceSign).toHaveBeenCalledTimes(ledger ? 1 : 3)
    );
    // Capture every already-started parallel software entry.
    const pending = h.deviceSign.mock.results.map((result) => result.value);
    const noSoftwareAction =
      !ledger && ['modalCancel', 'systemClose'].includes(route);
    if (route === 'modalCancel') {
      if (ledger) await fireEvent.press(h.view.getByText('Cancel'));
      else expect(h.view.queryByText('Cancel')).toBeNull();
    }
    if (route === 'systemClose') await h.systemBack();
    if (route === 'deviceReject' && ledger)
      await act(async () =>
        reject(
          new LedgerUserRejectedError('Transaction rejected on Ledger device')
        )
      );
    if (route === 'screenLeave') {
      await h.leave();
      await h.view.unmount();
    }
    if (route === 'listenerLapse')
      await act(async () => reviewGrant.leave(key));
    if (route === 'lock' || route === 'background' || route === 'rotation')
      await lapse(route);
    if (route === 'cleanup') await act(async () => h.controller.cleanup());
    if (route === 'replacement')
      await act(async () =>
        h.controller.initializeSigningFlow({
          ...inside(h.controller).currentRequest!,
          reviewGrantKey: undefined,
        })
      );
    if (noSoftwareAction) {
      expect(h.controller.getState().state).toBe('signing');
      expect(h.modal().props.visible).toBe(true);
    }
    const immediateAbort =
      [
        'modalCancel',
        'systemClose',
        'screenLeave',
        'cleanup',
        'replacement',
        'listenerLapse',
        'lock',
        'background',
        'rotation',
      ].includes(route) && !noSoftwareAction;
    expect(h.onSuccess).not.toHaveBeenCalled();
    if (['listenerLapse', 'lock', 'background', 'rotation'].includes(route)) {
      expect(h.alert).not.toHaveBeenCalled();
      // Background ends the request, which closes the review modal.
      expect(h.modal().props.visible).toBe(route !== 'background');
    }
    if (ledger && ['modalCancel', 'systemClose'].includes(route))
      expect(h.modal().props.visible).toBe(false);
    if (route === 'cleanup' || route === 'replacement') {
      expect(h.modal().props.visible).toBe(true);
      expect(h.controller.getState().state).toBe(
        route === 'cleanup' ? 'idle' : 'authenticating'
      );
    }
    expect(SessionKeyVault.isUnlocked()).toBe(
      noSoftwareAction || route === 'rotation' || (!locked && route !== 'lock')
    );
    // Ledger rows: after Cancel or a lapse on a request holding a review
    // capability, no entry starts after the one the loop entered; that entry can
    // still resolve, and its signature is discarded. Software rows: all entries
    // have already started, so nothing is held back and only delivery is withheld.
    h.deviceSign.mockResolvedValue(new Uint8Array([1]));
    await act(async () => {
      if (!(route === 'deviceReject' && ledger)) {
        for (const finish of releases) finish(new Uint8Array([1]));
      }
      await Promise.allSettled(pending);
      await Promise.all(h.signerRuns);
    });
    expect(h.deviceSign).toHaveBeenCalledTimes(
      ledger && (immediateAbort || route === 'deviceReject') ? 1 : 3
    );
    expect(h.onSuccess).toHaveBeenCalledTimes(noSoftwareAction ? 1 : 0);
    const lapsed = ['listenerLapse', 'lock', 'background', 'rotation'].includes(
      route
    );
    // A Ledger loop is aborted before it signals completion; a software batch has
    // already signed every entry in parallel, so its text is unchanged.
    // Background ends the request outright (answered, no text); the other
    // lapses end it with their text, shown as its result.
    expect(h.alert).not.toHaveBeenCalled();
    if (lapsed && route !== 'background')
      expect(onEnd).toHaveBeenCalledWith('lapsed', expect.anything(), {
        title: 'Request ended',
        message: ledger
          ? 'Your approval ended before signing finished. Try again in the dApp.'
          : texts.batch,
      });
    expect(SessionKeyVault.isUnlocked()).toBe(
      route === 'rotation' || (!locked && route !== 'lock')
    );
    // A WalletConnect device rejection closes the modal itself and ends the
    // request declined, once.
    if (route === 'deviceReject' && ledger) {
      expect(h.view.queryByText('Transaction Cancelled')).toBeNull();
      expect(
        h.view.queryByText(
          'You rejected this transaction on your Ledger device.'
        )
      ).toBeNull();
      expect(h.modal().props.visible).toBe(false);
      expect(onEnd).toHaveBeenCalledTimes(1);
      expect(onEnd).toHaveBeenCalledWith(
        'declined',
        expect.anything(),
        undefined
      );
    }
  }
);

// DEFECT for locked background alerts; REGRESSION for the other pre-signer boundaries.
it.each(
  (
    ['lock', 'background', 'rotation', 'listenerLapse', 'idle'] as const
  ).flatMap((route) =>
    [true, false].flatMap((ledger) =>
      [true, false].map((locked) => ({ route, ledger, locked }))
    )
  )
)(
  'cancelPopulation:beforeSigner:$route:ledger=$ledger:locked=$locked',
  async ({ route, ledger, locked }) => {
    const h = await openOutcome({
      locked,
      ledger,
      realSigner: true,
      sign: false,
    });
    // Hold the software authentication handoff before signer entry, as Ledger discovery does.
    if (!ledger)
      jest.spyOn(inside(h.controller), 'startSigning').mockResolvedValue();
    await activateApproval(h.signButton());
    expect(h.modal().props.visible).toBe(true);
    expect(reviewGrant.isValid(key)).toBe(true);
    if (route === 'idle')
      await act(async () => jest.advanceTimersByTime(61_000));
    else if (route === 'listenerLapse')
      await act(async () => reviewGrant.leave(key));
    else await lapse(route);
    // Background declines the request outright, so it shows no alert.
    expect(h.alert).toHaveBeenCalledTimes(route === 'background' ? 0 : 1);
    if (route !== 'background')
      expect(h.alert).toHaveBeenCalledWith(
        'Approval ended',
        route === 'idle'
          ? 'Your approval timed out. Unlock to review this request again.'
          : texts.unlock
      );
    expect(h.modal().props.visible).toBe(false);
    expect(h.deviceSign).not.toHaveBeenCalled();
    expect(h.onSuccess).not.toHaveBeenCalled();
    expect(reviewGrant.isValid(key)).toBe(false);
    expect(SessionKeyVault.isUnlocked()).toBe(
      route === 'rotation' || (!locked && route !== 'lock')
    );
  }
);
