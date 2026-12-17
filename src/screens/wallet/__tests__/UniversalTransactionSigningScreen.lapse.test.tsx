import { activateApproval } from './helpers/activateApproval';
import {
  setupOutcomeHarness,
  openOutcome,
  lapse,
  texts as legacyTexts,
  key,
  inside,
  reviewGrant,
  SessionKeyVault,
  act,
  fireEvent,
  waitFor,
} from './helpers/reviewOutcomeHarness';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { LedgerUserRejectedError } from '@/types/wallet';

setupOutcomeHarness();

// DEFECT harness: real coordinator and durable store; only the wire transport is fake.
import type React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
const callbackRegistry: typeof import('@/services/navigation/callbackRegistry') = require('@/services/navigation/callbackRegistry');
import {
  RequestCoordinator,
  EXIT_ANSWERS,
  type ExitReason,
  type RequestRef,
} from '@/services/walletconnect/requestCoordinator';
import { HandledStore } from '@/services/walletconnect/handledStore';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
const mockRequestRef: RequestRef = {
  version: 2,
  kind: 'request',
  topic: 'outcome-topic',
  id: 'fixture-request',
};
jest.mock('@/screens/wallet/UniversalTransactionSigningScreen', () => {
  const Actual = jest.requireActual(
    '@/screens/wallet/UniversalTransactionSigningScreen'
  ).default;
  return {
    __esModule: true,
    default: (
      props: React.ComponentProps<
        typeof import('../UniversalTransactionSigningScreen').default
      >
    ) => {
      const params = props.route.params;
      return require('react').createElement(Actual, {
        ...props,
        route: {
          ...props.route,
          params: {
            ...params,
            ...(params.walletConnect
              ? {
                  callbackId: 'coordinator-outcome',
                  walletConnect: {
                    ...params.walletConnect,
                    ref: mockRequestRef,
                  },
                }
              : {}),
          },
        },
      });
    },
  };
});
let coordinator: RequestCoordinator;
let onEnd: jest.Mock<
  Promise<void>,
  [ExitReason, unknown?, { title: string; message?: string }?]
>;
const wireAnswers: { recorded: boolean; code: number; message: string }[] = [];
beforeEach(async () => {
  await AsyncStorage.clear();
  wireAnswers.length = 0;
  coordinator = new RequestCoordinator({
    store: new HandledStore(),
    transport: {
      rejectRequestV2: async (_topic, _id, error) => {
        const persisted = new HandledStore();
        await persisted.load();
        wireAnswers.push({
          ...error,
          recorded: persisted.isHandled(mockRequestRef),
        });
      },
      rejectRequestV1: async () => {},
      rejectProposalV1: async () => {},
      rejectProposalV2: async () => {},
    },
  });
  jest.spyOn(RequestCoordinator, 'getInstance').mockReturnValue(coordinator);
  await coordinator.admit(mockRequestRef);
  onEnd = jest.fn(async (reason: ExitReason) => {
    await coordinator.settle(mockRequestRef, reason);
  });
  jest
    .spyOn(callbackRegistry, 'getNavigationCallbacks')
    .mockReturnValue({ onEnd });
});
afterEach(() => coordinator.__resetForTests());
// `shown` is the ending's text, handed to the caller to show as the result.
const expectEnd = (
  reason: Exclude<ExitReason, 'session-ended'>,
  shown?: { title: string; message?: string }
) => {
  expect(onEnd).toHaveBeenCalledTimes(1);
  expect(onEnd).toHaveBeenCalledWith(
    reason,
    expect.objectContaining({ navigate: expect.any(Function) }),
    shown
  );
  expect(wireAnswers).toEqual([{ ...EXIT_ANSWERS[reason], recorded: true }]);
};
const texts = {
  ...legacyTexts,
  lock: 'Your approval ended before signing finished. Try again in the dApp.',
  idle: 'Your approval timed out. Unlock to review this request again.',
  batch: legacyTexts.batch.replace(
    'start the request again',
    'try again in the dApp'
  ),
};

// DEFECT: a swallowed Ledger lookup failure must not leave the sequential loop unwatched.
it('lapseAbortsLoopWhenLedgerLookupFailed', async () => {
  jest
    .mocked(SecureKeyManager.getLedgerSigningInfo)
    .mockRejectedValueOnce(new Error('Ledger lookup failed'));
  const h = await openOutcome({
    locked: false,
    ledger: true,
    realSigner: true,
    entries: 3,
    sign: false,
  });
  let finish!: (bytes: Uint8Array) => void;
  h.deviceSign.mockImplementationOnce(
    () =>
      new Promise<Uint8Array>((resolve) => {
        finish = resolve;
      })
  );
  h.deviceSign.mockResolvedValue(new Uint8Array([1]));
  await activateApproval(h.signButton());
  await waitFor(() => expect(h.deviceSign).toHaveBeenCalledTimes(1));
  expect(SecureKeyManager.getLedgerSigningInfo).toHaveBeenCalled();
  expect(h.controller.getState().isLedgerFlow).toBe(false);
  expect(
    inside(h.controller).currentRequest!.walletConnectParams!.sequentialSigning
  ).toBe(true);
  await lapse('lock');
  expect(h.alert).not.toHaveBeenCalled();
  await act(async () => {
    finish(new Uint8Array([1]));
    await Promise.all(h.signerRuns);
  });
  expect(h.deviceSign).toHaveBeenCalledTimes(1);
  expect(h.onSuccess).not.toHaveBeenCalled();
  expect(h.alert).not.toHaveBeenCalled();
  expectEnd('lapsed', { title: 'Request ended', message: texts.lock });
  expect(h.modal().props.visible).toBe(false);
});

const signingState = (controller: Parameters<typeof inside>[0]) =>
  controller as unknown as {
    signingAbortController: AbortController;
    cancelledFlowGeneration: number;
  };

async function pendingLedger(locked = false) {
  const h = await openOutcome({
    locked,
    ledger: true,
    realSigner: true,
    entries: 3,
  });
  let finish!: (bytes: Uint8Array) => void;
  let reject!: (error: Error) => void;
  h.deviceSign.mockImplementationOnce(
    () =>
      new Promise<Uint8Array>((resolve, fail) => {
        finish = resolve;
        reject = fail;
      })
  );
  h.deviceSign.mockResolvedValue(new Uint8Array([1]));
  return {
    ...h,
    finish: async () => {
      await act(async () => {
        finish(new Uint8Array([1]));
        await Promise.allSettled(h.signerRuns);
      });
    },
    rejectDevice: async () => {
      await act(async () => {
        reject(
          new LedgerUserRejectedError('Transaction rejected on Ledger device')
        );
        await Promise.allSettled(h.signerRuns);
      });
    },
    fail: async () => {
      await act(async () => {
        reject(new Error('communication failed'));
        await Promise.allSettled(h.signerRuns);
      });
    },
  };
}

// DEFECT: a lapse must have the same entry bound as Cancel, while retaining its outcome.
it.each(
  (['lock', 'background', 'rotation'] as const).flatMap((reason) =>
    [true, false].map((locked) => ({ reason, locked }))
  )
)(
  'lapseAbortsLedgerLoop:$reason:locked=$locked',
  async ({ reason, locked }) => {
    const h = await pendingLedger(locked);
    await h.ready();
    await waitFor(() => expect(h.deviceSign).toHaveBeenCalledTimes(1));
    expect(h.controller.getState().signingProgress?.currentStep).toBe(1);
    const abort = jest.spyOn(
      signingState(h.controller).signingAbortController,
      'abort'
    );
    await lapse(reason);
    // The background end also calls cancel(); later notifications must not
    // repeat that cancellation or start another device entry.
    const abortsAtLapse = abort.mock.calls.length;
    expect(abortsAtLapse).toBeGreaterThan(0);
    await act(async () => reviewGrant.revoke(false));
    expect(abort).toHaveBeenCalledTimes(abortsAtLapse);
    expect(h.alert).not.toHaveBeenCalled();
    expect(h.modal().props.visible).toBe(reason !== 'background');
    if (reason === 'background') expectEnd('lapsed');
    expect(reviewGrant.isValid(key)).toBe(false);
    expect(SessionKeyVault.isUnlocked()).toBe(
      reason === 'rotation' || (!locked && reason !== 'lock')
    );
    await h.finish();
    expect(h.deviceSign).toHaveBeenCalledTimes(1);
    expect(h.onSuccess).not.toHaveBeenCalled();
    expect(h.alert).not.toHaveBeenCalled();
    if (reason === 'background') expectEnd('lapsed');
    else expectEnd('lapsed', { title: 'Request ended', message: texts.lock });
    expect(h.modal().props.visible).toBe(false);
    expect(reviewGrant.isValid(key)).toBe(false);
    expect(reviewGrant.isUnspent(key)).toBe(false);
    expect(SessionKeyVault.isUnlocked()).toBe(
      reason === 'rotation' || (!locked && reason !== 'lock')
    );
  }
);

// REGRESSION: lapses already preserve generation so onComplete can publish the outcome.
it('lapseDoesNotBumpGeneration', async () => {
  const h = await pendingLedger();
  await h.ready();
  await waitFor(() => expect(h.deviceSign).toHaveBeenCalledTimes(1));
  const generation = signingState(h.controller).cancelledFlowGeneration;
  await lapse('lock');
  expect(signingState(h.controller).cancelledFlowGeneration).toBe(generation);
  await h.finish();
  expect(h.onSuccess).not.toHaveBeenCalled();
  expect(h.alert).not.toHaveBeenCalled();
  expectEnd('lapsed', { title: 'Request ended', message: expect.any(String) });
});

// Observe real subscriptions and their real unsubscribe functions.
function countListeners() {
  const active = new Set<() => void>();
  const subscribe = reviewGrant.subscribe;
  jest.spyOn(reviewGrant, 'subscribe').mockImplementation((listener) => {
    active.add(listener);
    const stop = subscribe(listener);
    return () => {
      active.delete(listener);
      stop();
    };
  });
  return active;
}

// DEFECT: every entered signer owns exactly one temporary lapse subscription.
it.each([
  'success',
  'signer error',
  'user Cancel',
  'cleanup',
  'resetAfterDismiss',
  'flow replacement',
  'signing catch',
] as const)('lapseSubscriptionEndsOnEveryExit:%s', async (exit) => {
  const listeners = countListeners();
  const h = await pendingLedger();
  const before = listeners.size;
  const previousListeners = new Set(listeners);
  const request = {
    ...inside(h.controller).currentRequest!,
    reviewGrantKey: undefined,
  };
  await h.ready();
  await waitFor(() => expect(h.deviceSign).toHaveBeenCalledTimes(1));
  expect(listeners.size).toBe(before + 1);
  const firstSubscription = [...listeners].find(
    (listener) => !previousListeners.has(listener)
  )!;
  const abort = jest.spyOn(
    signingState(h.controller).signingAbortController,
    'abort'
  );
  if (exit === 'user Cancel') await fireEvent.press(h.view.getByText('Cancel'));
  if (exit === 'cleanup') await act(async () => h.controller.cleanup());
  if (exit === 'resetAfterDismiss')
    await act(async () => h.controller.resetAfterDismiss());
  if (exit === 'flow replacement')
    await act(async () => h.controller.initializeSigningFlow(request));
  if (
    [
      'user Cancel',
      'cleanup',
      'resetAfterDismiss',
      'flow replacement',
    ].includes(exit)
  ) {
    expect(listeners.size).toBe(before);
    // A stale listener must not observe the next request while the old device waits.
    const calls = abort.mock.calls.length;
    await act(async () => reviewGrant.revoke(false));
    expect(abort).toHaveBeenCalledTimes(calls);
  }
  let finishDelivery = () => {};
  if (exit === 'success') {
    h.onSuccess.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDelivery = resolve;
        })
    );
  }
  let stopThrowing = () => {};
  let callbackThrew = false;
  if (exit === 'signing catch') {
    // A controller state subscriber throws from the signer error callback,
    // exercising the controller catch with the real signer.
    stopThrowing = h.controller.subscribe((state) => {
      if (state.ledgerStatus === 'error' && !callbackThrew) {
        callbackThrew = true;
        throw new Error('callback failed');
      }
    });
  }
  if (exit === 'signer error' || exit === 'signing catch') await h.fail();
  else await h.finish();
  stopThrowing();
  if (exit === 'signing catch') expect(callbackThrew).toBe(true);
  expect(listeners.size).toBe(before);
  expect(listeners.has(firstSubscription)).toBe(false);
  await act(async () => finishDelivery());
  // A second entered signer gets its own subscription on the same controller.
  await h.freshUnlock();
  await act(async () => {
    await h.controller.initializeSigningFlow({
      ...request,
      reviewGrantKey: key,
    });
    expect(reviewGrant.bind(key, inside(h.controller).getReviewDigest()!)).toBe(
      true
    );
    await h.controller.authenticateWithReviewGrant(key);
  });
  let secondFinish!: (bytes: Uint8Array) => void;
  h.deviceSign.mockImplementationOnce(
    () =>
      new Promise<Uint8Array>((resolve) => {
        secondFinish = resolve;
      })
  );
  await h.ready();
  expect(h.deviceSign.mock.calls.length).toBeGreaterThan(1);
  expect(listeners.has(firstSubscription)).toBe(false);
  expect(listeners.size).toBe(before + 1);
  await act(async () => h.controller.cancel({ byUser: true }));
  expect(listeners.size).toBe(before);
  await act(async () => {
    secondFinish(new Uint8Array([1]));
    await Promise.allSettled(h.signerRuns);
  });
  expect(listeners.size).toBe(before);
});

// REGRESSION: failed pauses never enter a signer and must not create a listener.
it('lapseSubscriptionEndsOnEveryExit:pause failed', async () => {
  const listeners = countListeners();
  const h = await pendingLedger();
  const before = listeners.size;
  const countsAtFailure: number[] = [];
  const stop = h.controller.subscribe((state) => {
    if (state.state === 'error') countsAtFailure.push(listeners.size);
    if (state.state === 'signing')
      SessionKeyVault.set('replacement fixture', 'pin');
  });
  await h.ready();
  stop();
  expect(h.deviceSign).not.toHaveBeenCalled();
  expect(countsAtFailure).toEqual([before]);
  expect(listeners.size).toBe(before);
  expect(h.alert).toHaveBeenCalledWith('Approval ended', texts.unlock);
  await h.freshUnlock();
  h.deviceSign.mockReset().mockImplementation(async () => {
    expect(listeners.size).toBe(before + 1);
    return new Uint8Array([1]);
  });
  await activateApproval(h.signButton());
  await h.ready();
  await act(async () => {
    await Promise.all(h.signerRuns);
  });
  expect(h.onSuccess).toHaveBeenCalledTimes(1);
  expect(listeners.size).toBe(before);
});

// REGRESSION: only the request's key controls its signer; another key can lapse independently.
it('lapseOnOtherKeyDoesNotAbort', async () => {
  const h = await openOutcome({
    locked: false,
    ledger: true,
    realSigner: true,
    entries: 3,
    sign: false,
    waitingKeys: [key, 'other'],
  });
  await activateApproval(h.signButton());
  let finish!: (bytes: Uint8Array) => void;
  h.deviceSign.mockImplementationOnce(
    () =>
      new Promise<Uint8Array>((resolve) => {
        finish = resolve;
      })
  );
  h.deviceSign.mockResolvedValue(new Uint8Array([1]));
  await h.ready();
  await waitFor(() => expect(h.deviceSign).toHaveBeenCalledTimes(1));
  const signal = signingState(h.controller).signingAbortController.signal;
  await act(async () => reviewGrant.leave('other'));
  expect(reviewGrant.isValid('other')).toBe(false);
  expect(reviewGrant.isValid(key)).toBe(true);
  expect(signal.aborted).toBe(false);
  await act(async () => {
    finish(new Uint8Array([1]));
    await Promise.all(h.signerRuns);
  });
  expect(h.deviceSign).toHaveBeenCalledTimes(3);
  expect(h.onSuccess).toHaveBeenCalledTimes(1);
  expect(h.alert).not.toHaveBeenCalled();
});

// REGRESSION: a lock with a flow open alerts exactly once, as do duplicate background emits.
it.each(
  (['background', 'lock', 'rotation'] as const).flatMap((reason) =>
    [true, false].map((locked) => ({ reason, locked }))
  )
)(
  'backgroundBeforeSignerAlertsOnce:$reason:locked=$locked',
  async ({ reason, locked }) => {
    const h = await openOutcome({ locked, ledger: true, realSigner: true });
    expect(h.controller.getState().state).toBe('authenticating');
    const cancel = jest.spyOn(h.controller, 'cancel');
    await lapse(reason);
    // Later emits belong to the same ended flow.
    await act(async () => reviewGrant.revoke(false));
    if (reason === 'background') {
      expect(h.alert).not.toHaveBeenCalled();
      expectEnd('background');
    } else {
      expect(h.alert).toHaveBeenCalledTimes(1);
      expect(h.alert).toHaveBeenCalledWith('Approval ended', texts.unlock);
      expect(onEnd).not.toHaveBeenCalled();
    }
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(h.modal().props.visible).toBe(false);
    expect(h.deviceSign).not.toHaveBeenCalled();
    expect(SessionKeyVault.isUnlocked()).toBe(
      reason === 'rotation' || (!locked && reason !== 'lock')
    );
  }
);

// The request a device rejection ends, with no tap: declined, the reason a Close
// tap on the cancelled state produced before the modal closed itself.
const expectRejectionEnded = (h: Awaited<ReturnType<typeof pendingLedger>>) => {
  expectEnd('declined');
  expect(h.view.queryByText('Transaction Cancelled')).toBeNull();
  expect(
    h.view.queryByText('You rejected this transaction on your Ledger device.')
  ).toBeNull();
  expect(h.modal().props.visible).toBe(false);
};

// DEFECT: a device rejection ends the request once; later grant notifications
// must not end it again or differently.
it('deviceRejectionEndsDeclinedOnceThroughLaterEmit', async () => {
  const h = await pendingLedger(true);
  await h.ready();
  await waitFor(() => expect(h.deviceSign).toHaveBeenCalledTimes(1));
  // Drive the real device rejection callback through the real signer.
  await h.rejectDevice();
  expectRejectionEnded(h);
  await lapse('lock');
  await act(async () => reviewGrant.revoke(false));
  expect(h.alert).not.toHaveBeenCalled();
  expect(h.onSuccess).not.toHaveBeenCalled();
  expectRejectionEnded(h);
});

// REGRESSION: rejecting the entered entry after a lapse still ends the request
// declined, once, not lapsed.
it('lapseThenDeviceRejectionEndsDeclinedOnce', async () => {
  const h = await pendingLedger(true);
  await h.ready();
  await waitFor(() => expect(h.deviceSign).toHaveBeenCalledTimes(1));
  await lapse('lock');
  await h.rejectDevice();
  expectRejectionEnded(h);
  expect(h.alert).not.toHaveBeenCalled();
  expect(h.onSuccess).not.toHaveBeenCalled();
  expect(h.deviceSign).toHaveBeenCalledTimes(1);
  await act(async () => reviewGrant.revoke(false));
  expect(h.alert).not.toHaveBeenCalled();
  expect(h.onSuccess).not.toHaveBeenCalled();
  expectRejectionEnded(h);
});

// DEFECT: a pending caller rejection must block every later Sign tap.
it.each([true, false])('rejectBlocksLaterSign:locked=%s', async (locked) => {
  const h = await openOutcome({ locked, sign: false });
  let finishReject!: () => void;
  h.onReject.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishReject = resolve;
      })
  );
  const initialize = jest.spyOn(h.controller, 'initializeSigningFlow');
  expect(reviewGrant.isUnspent(key)).toBe(true);
  let rejection!: Promise<void>;
  // Native presses do not await an async onPress handler before the next tap.
  await act(async () => {
    rejection = fireEvent.press(h.view.getByText('Reject'));
  });
  expect(h.onReject).toHaveBeenCalledTimes(1);
  await activateApproval(h.signButton());
  expect(initialize).not.toHaveBeenCalled();
  expect(h.modal().props.visible).toBe(false);
  expect(h.signer).not.toHaveBeenCalled();
  await act(async () => {
    finishReject();
    await rejection;
  });
});

// REGRESSION: the post-loop abort check already distinguishes E from B.
it.each([3, 1])('lapseDuringLastEntryShowsE:entries=%s', async (entries) => {
  const h = await openOutcome({
    locked: true,
    ledger: true,
    realSigner: true,
    entries,
  });
  let finish!: (bytes: Uint8Array) => void;
  h.deviceSign.mockImplementation(async () => {
    if (h.deviceSign.mock.calls.length === entries)
      return new Promise<Uint8Array>((resolve) => {
        finish = resolve;
      });
    return new Uint8Array([1]);
  });
  await h.ready();
  await waitFor(() => expect(h.deviceSign).toHaveBeenCalledTimes(entries));
  await lapse('lock');
  await act(async () => {
    finish(new Uint8Array([1]));
    await Promise.all(h.signerRuns);
  });
  expect(h.alert).not.toHaveBeenCalled();
  expectEnd('lapsed', { title: 'Request ended', message: texts.lock });
  expect(h.onSuccess).not.toHaveBeenCalled();
  expect(h.modal().props.visible).toBe(false);
});

// REGRESSION: cleanup during planning already stops parallel signing.
it('abortBeforeParallelStartSignsNothing', async () => {
  const h = await openOutcome({ locked: true, realSigner: true, sign: false });
  const signer = jest
    .requireActual('@/services/transactions/unifiedSigner')
    .UnifiedTransactionSigner.getInstance();
  const plan = signer.planBatch.bind(signer);
  let stateDuringPlanning: string | undefined;
  const planning = jest
    .spyOn(signer, 'planBatch')
    .mockImplementationOnce(async (request) => {
      const plans = await plan(request);
      stateDuringPlanning = h.controller.getState().state;
      h.controller.cleanup();
      return plans;
    });
  h.deviceSign.mockResolvedValue(new Uint8Array([1]));
  try {
    await activateApproval(h.signButton());
    await act(async () => {
      await Promise.all(h.signerRuns);
    });
    expect(planning).toHaveBeenCalledTimes(1);
    expect(stateDuringPlanning).toBe('signing');
    expect(h.deviceSign).not.toHaveBeenCalled();
    expect(h.onSuccess).not.toHaveBeenCalled();
  } finally {
    planning.mockRestore();
  }
});

// DEFECT: the real modal excludes user rejection from onComplete(false); for a
// WalletConnect request it closes itself, so the rejection answers declined.
it('DEFECT entered Ledger rejection answers declined once with no tap', async () => {
  const h = await pendingLedger(true);
  await h.ready();
  await waitFor(() => expect(h.deviceSign).toHaveBeenCalledTimes(1));
  await h.rejectDevice();
  expectRejectionEnded(h);
  await act(async () => h.modal().props.onCancel());
  expectEnd('declined');
});

// DEFECT (U4b population table, T1): the presenting surface ending a review
// after the signer was entered is a system exit like background, so the dApp
// hears 'lapsed', never the 'User rejected.' that abandoning would send for
// something the person approved.
it.each([true, false])(
  'DEFECT the surface leaving after the signer was entered ends the request lapsed once (locked=%s)',
  async (locked) => {
    const h = await pendingLedger(locked);
    await h.ready();
    await waitFor(() => expect(h.deviceSign).toHaveBeenCalledTimes(1));
    expect(h.controller.hasEnteredSigner()).toBe(true);
    await h.leave();
    expectEnd('lapsed');
    await h.leave();
    expect(onEnd).toHaveBeenCalledTimes(1);
    await h.finish();
    expect(h.onSuccess).not.toHaveBeenCalled();
  }
);

it('DEFECT the surface leaving before the signer was entered does not end the request as lapsed', async () => {
  const h = await openOutcome({
    locked: false,
    ledger: true,
    realSigner: true,
    entries: 3,
  });
  expect(h.controller.hasEnteredSigner()).toBe(false);
  await h.leave();
  expect(onEnd).not.toHaveBeenCalled();
});
