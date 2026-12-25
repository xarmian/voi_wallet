import {
  setupOutcomeHarness,
  openOutcome,
  act,
  fireEvent,
} from './helpers/reviewOutcomeHarness';
import type { UnifiedSigningCallbacks } from '@/services/transactions/unifiedSigner';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

// require, not import: the spy must land on the mocked module itself.
const callbackRegistry: typeof import('@/services/navigation/callbackRegistry') = require('@/services/navigation/callbackRegistry');

// The harness runs the real screen, modal and controller; only the signer fails.
setupOutcomeHarness();

/** An unlocked WalletConnect request that holds no review grant. */
async function refuse(error: Error) {
  const onEnd = jest.fn(async () => {});
  jest
    .spyOn(callbackRegistry, 'getNavigationCallbacks')
    .mockReturnValue({ onEnd });
  const h = await openOutcome({ locked: false, waitingKeys: [] });
  expect(h.modal().props.request.reviewGrantKey).toBeUndefined();
  h.signer.mockImplementationOnce(
    async (_request: unknown, callbacks: UnifiedSigningCallbacks) => {
      callbacks.onError?.(error);
      callbacks.onComplete?.({ success: false, error });
    }
  );
  for (const digit of '123456') await fireEvent.press(h.view.getByText(digit));
  await act(async () => {});
  expect(h.signer).toHaveBeenCalledTimes(1);
  return { ...h, onEnd };
}

it('ends an unlocked WalletConnect request when the signer refuses it', async () => {
  const h = await refuse(new Error('entry 1 cannot be signed'));

  expect(h.onEnd).toHaveBeenCalledTimes(1);
  expect(h.onEnd).toHaveBeenCalledWith('sign-failed', expect.anything(), {
    title: 'Signing failed',
    message: "Couldn't sign. Try again in the dApp.",
  });
  expect(h.modal().props.visible).toBe(false);
  expect(h.onSuccess).not.toHaveBeenCalled();
  expect(h.onReject).not.toHaveBeenCalled();
  expect(h.alert).not.toHaveBeenCalled();
});
