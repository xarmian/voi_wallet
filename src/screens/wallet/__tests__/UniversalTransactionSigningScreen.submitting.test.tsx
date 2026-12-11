/**
 * An in-app signing review hands the signed group to its caller, which sends
 * it and waits for the network. Until that ends, Sign and Reject do nothing.
 */
import { TouchableOpacity } from 'react-native';
import {
  setupOutcomeHarness,
  openOutcome,
  act,
  fireEvent,
} from './helpers/reviewOutcomeHarness';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

setupOutcomeHarness();

const authModal: typeof import('@/components/UnifiedTransactionAuthModal') = require('@/components/UnifiedTransactionAuthModal');

type Review = Awaited<ReturnType<typeof openOutcome>>;

type FiberLike = {
  elementType: unknown;
  memoizedProps: { onPress?: () => Promise<void> } | null;
  return: FiberLike | null;
};
/** The button's own onPress, which runs even while the button is disabled. */
const handlerOf = (label: object) => {
  let fiber = (label as { unstable_fiber: FiberLike | null }).unstable_fiber;
  while (fiber && fiber.elementType !== TouchableOpacity) fiber = fiber.return;
  const onPress = fiber?.memoizedProps?.onPress;
  if (!onPress) throw new Error('not inside a TouchableOpacity');
  return onPress;
};

const reject = (h: Review) => h.view.getByText('Reject');
const submittingLabel = (h: Review) => h.view.queryByText('Submitting…');

/** A signed request whose onSuccess is still running. */
async function openSending(inApp = true) {
  let resolve!: () => void;
  let fail!: (error: Error) => void;
  const h = await openOutcome({ locked: false, inApp });
  const before = {
    sign: handlerOf(h.signButton()),
    reject: handlerOf(reject(h)),
  };
  h.onSuccess.mockImplementationOnce(
    () =>
      new Promise<void>((res, rej) => {
        resolve = res;
        fail = rej;
      })
  );
  await h.complete();
  expect(h.onSuccess).toHaveBeenCalledTimes(1);
  return {
    ...h,
    /** Each button's onPress as it was before the send began. */
    before,
    resolve: () => act(async () => resolve()),
    fail: () => act(async () => fail(new Error('send failed'))),
  };
}

const expectNothingHappened = (h: Review) => {
  expect(h.onReject).not.toHaveBeenCalled();
  expect(h.goBack).not.toHaveBeenCalled();
  expect(h.modal().props.visible).toBe(false);
  expect(h.modal().props.request).toBeNull();
  expect(h.signer).toHaveBeenCalledTimes(1);
  expect(h.onSuccess).toHaveBeenCalledTimes(1);
};

const expectLive = (h: Review) => {
  expect(submittingLabel(h)).toBeNull();
  const sign = h.view.getByRole('button', { name: 'Sign with PIN' });
  expect(sign).toBeEnabled();
  expect(sign).not.toBeBusy();
  expect(reject(h)).toBeEnabled();
};

it('turns off both buttons and says so while the signed group is being sent', async () => {
  const h = await openSending();

  const sign = h.view.getByRole('button', { name: 'Submitting…' });
  expect(submittingLabel(h)).toBeTruthy();
  expect(sign).toBeDisabled();
  expect(sign.props.accessibilityState).toMatchObject({
    disabled: true,
    busy: true,
  });
  const rejectButton = h.view.getByRole('button', { name: 'Reject' });
  expect(rejectButton).toBeDisabled();
  expect(rejectButton.props.accessibilityState).toMatchObject({
    disabled: true,
  });

  await fireEvent.press(rejectButton);
  await fireEvent.press(sign);
  expectNothingHappened(h);
});

it.each(['sign', 'reject'] as const)(
  'refuses a %s tap that reaches the handler while the group is being sent',
  async (button) => {
    const h = await openSending();
    await act(async () => {
      await h.before[button]();
    });
    expectNothingHappened(h);
  }
);

it('turns both buttons back on when the send ends', async () => {
  const h = await openSending();
  expect(submittingLabel(h)).toBeTruthy();
  await h.resolve();
  expectLive(h);
  await fireEvent.press(reject(h));
  expect(h.onReject).toHaveBeenCalledTimes(1);
});

it('turns both buttons back on when the send fails', async () => {
  // The modal doesn't wait for onComplete, so catch its rejection here.
  let outcome: Promise<unknown> = Promise.resolve();
  const Modal = authModal.default;
  jest.spyOn(authModal, 'default').mockImplementation((props) =>
    Modal({
      ...props,
      onComplete: (success, value) => {
        const handled: unknown = props.onComplete(success, value);
        outcome = Promise.resolve(handled).catch((error: unknown) => error);
      },
    })
  );
  const h = await openSending();
  expect(submittingLabel(h)).toBeTruthy();
  await h.fail();
  expect(await outcome).toEqual(new Error('send failed'));
  expectLive(h);
  await fireEvent.press(h.signButton());
  expect(h.modal().props.visible).toBe(true);
});

it('leaves a WalletConnect review as it is while its answer is being sent', async () => {
  const h = await openSending(false);
  expect(h.modal().props.visible).toBe(true);
  expect(submittingLabel(h)).toBeNull();
  expect(h.signButton()).toBeEnabled();
  expect(reject(h)).toBeEnabled();
  await fireEvent.press(reject(h));
  expect(h.onReject).toHaveBeenCalledTimes(1);
  await h.resolve();
});
