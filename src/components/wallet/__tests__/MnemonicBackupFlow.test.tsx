/**
 * MnemonicBackupFlow with none of its optional wording and layout props (as
 * account creation uses it), and with the ones the recovery-phrase screen adds.
 *
 * SECURITY NOTE: the phrase is a made-up fixture.
 */
import React from 'react';
import { Alert, Share, StyleSheet, Text } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import {
  completeQuiz,
  pressWrongQuizOption,
} from '@/__tests__/fixtures/mnemonicQuiz';
import { MAX_MISTAKES } from '../mnemonicQuiz';
import MnemonicBackupFlow from '../MnemonicBackupFlow';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: () => {} }));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: require('react-native').View,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-reanimated', () => {
  const mock = jest.requireActual('react-native-reanimated/mock');
  return { ...mock, __esModule: true, default: mock.default ?? mock };
});

const PHRASE = 'abandon ability able abandon absent absorb abandon abstract';
const WORDS = PHRASE.split(' ');
const PREFIX = 'backup-verification';
const MISMATCH = "That didn't match. Compare your copy with these words.";

type Props = Partial<React.ComponentProps<typeof MnemonicBackupFlow>>;
const onBackupConfirmed = jest.fn();
const onBack = jest.fn();
const open = (props: Props = {}) =>
  render(
    <MnemonicBackupFlow
      mnemonic={PHRASE}
      onBackupConfirmed={onBackupConfirmed}
      requireVerification
      allowSkipVerification={false}
      onBack={onBack}
      {...props}
    />
  );
type View = Awaited<ReturnType<typeof open>>;

async function failCheck(view: View) {
  for (let mistake = 0; mistake <= MAX_MISTAKES; mistake++) {
    await pressWrongQuizOption(view, PREFIX, WORDS);
  }
}
const bottomPadding = (view: View) =>
  StyleSheet.flatten(
    view.container.queryAll(
      (node) => node.type === ('RCTScrollView' as never)
    )[0].props.contentContainerStyle
  ).paddingBottom;

let alert: jest.SpyInstance;
beforeEach(() => {
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('with none of the optional wording props', () => {
  it('opens on the phrase with its own words and no extra controls', async () => {
    const view = await open();
    expect(view.getByText('Your Recovery Phrase')).toBeTruthy();
    expect(view.getByText('Continue to Verification')).toBeTruthy();
    expect(view.getByText('absorb')).toBeTruthy();
    expect(view.queryByTestId('mnemonic-grid')).toBeNull();
    expect(view.queryByText(/^cop(y|ied)/i)).toBeNull();
    expect(view.queryByText('Share')).toBeNull();
    expect(view.getByText('Security Tips:')).toBeTruthy();
    expect(view.getByText(/Never share it with anyone/)).toBeTruthy();
    expect(bottomPadding(view)).toBe(60);
  });

  it('checks under its own title, and Back returns to the phrase', async () => {
    const view = await open();
    await fireEvent.press(view.getByTestId('backup-continue'));
    expect(view.getByText('Verify Backup')).toBeTruthy();
    expect(view.queryByText('Show it again')).toBeNull();
    expect(bottomPadding(view)).toBe(60);
    await fireEvent.press(view.getByLabelText('Back to recovery phrase'));
    expect(view.getByTestId('backup-continue')).toBeTruthy();
    expect(onBack).not.toHaveBeenCalled();
  });

  it('returns to the phrase with no extra line after too many wrong answers', async () => {
    const view = await open();
    await fireEvent.press(view.getByTestId('backup-continue'));
    await failCheck(view);
    expect(view.getByTestId('backup-continue')).toBeTruthy();
    expect(view.queryByText(MISMATCH)).toBeNull();
  });

  it('reports a passed check only after the alert is confirmed', async () => {
    const view = await open();
    await fireEvent.press(view.getByTestId('backup-continue'));
    await completeQuiz(view, PREFIX, WORDS);
    expect(onBackupConfirmed).not.toHaveBeenCalled();
    const [title, , buttons] = alert.mock.calls[0];
    expect(title).toBe('Verification Successful!');
    await act(async () => buttons[0].onPress());
    expect(onBackupConfirmed).toHaveBeenCalledTimes(1);
    expect(onBackupConfirmed).toHaveBeenCalledWith({ verified: true });
  });
});

describe('with the optional props', () => {
  it('reports a passed check at once without the alert', async () => {
    const view = await open({ startAtCheck: true, successAlert: false });
    await completeQuiz(view, PREFIX, WORDS);
    expect(alert).not.toHaveBeenCalled();
    expect(onBackupConfirmed).toHaveBeenCalledTimes(1);
    expect(onBackupConfirmed).toHaveBeenCalledWith({ verified: true });
  });

  it('Back leaves a check it opened on, and returns to the phrase once that was shown', async () => {
    const view = await open({ startAtCheck: true, showAgain: true });
    await fireEvent.press(view.getByLabelText('Go back'));
    expect(onBack).toHaveBeenCalledTimes(1);
    await fireEvent.press(view.getByText('Show it again'));
    await fireEvent.press(view.getByTestId('backup-continue'));
    await fireEvent.press(view.getByLabelText('Back to recovery phrase'));
    expect(view.getByTestId('backup-continue')).toBeTruthy();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('says to compare the copy after too many wrong answers, until the next check', async () => {
    const view = await open({ startAtCheck: true, showAgain: true });
    await failCheck(view);
    expect(view.getByText(MISMATCH)).toBeTruthy();
    await fireEvent.press(view.getByTestId('backup-continue'));
    await fireEvent.press(view.getByText('Show it again'));
    expect(view.queryByText(MISMATCH)).toBeNull();
  });

  it('shows the notices above the words, its labels, the grid and the inset', async () => {
    const view = await open({
      notices: <Text>Read this first</Text>,
      continueLabel: "I've written it down",
      checkTitle: 'Quick check',
      wordLayout: 'grid',
      showTips: false,
      bottomInset: 100,
    });
    expect(view.queryByText('Security Tips:')).toBeNull();
    expect(view.queryByText(/Never share it with anyone/)).toBeNull();
    const tree = JSON.stringify(view.toJSON());
    expect(tree.indexOf('Read this first')).toBeGreaterThan(-1);
    expect(tree.indexOf('Read this first')).toBeLessThan(
      tree.indexOf('absorb')
    );
    expect(view.getByTestId('mnemonic-grid')).toBeTruthy();
    expect(bottomPadding(view)).toBe(160);
    await fireEvent.press(view.getByText("I've written it down"));
    expect(view.getByText('Quick check')).toBeTruthy();
    expect(view.queryByText('Verify Backup')).toBeNull();
    expect(bottomPadding(view)).toBe(160);
  });

  it('offers Share as one full-width button, and no Copy', async () => {
    const view = await open({ showShareOption: true });
    expect(
      StyleSheet.flatten(view.getByLabelText('Share').props.style)
    ).toMatchObject({ width: '100%', marginTop: 16 });
    expect(view.queryByLabelText(/^cop(y|ied)/i)).toBeNull();
    expect(view.queryByText(/^cop(y|ied)/i)).toBeNull();
  });

  it('shares only after the warning, and not once the phrase is gone', async () => {
    const share = jest.spyOn(Share, 'share').mockResolvedValue({
      action: Share.dismissedAction,
      activityType: undefined,
    });
    const view = await open({ showShareOption: true });
    await fireEvent.press(view.getByText('Share'));
    expect(share).not.toHaveBeenCalled();
    const [title, , buttons] = alert.mock.calls[0];
    expect(title).toBe('Security Warning');
    await act(async () => buttons[1].onPress());
    expect(share).toHaveBeenCalledTimes(1);
    expect(share).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining(PHRASE) })
    );
    await view.unmount();
    await act(async () => buttons[1].onPress());
    expect(share).toHaveBeenCalledTimes(1);
  });

  it('says that sharing failed, with no detail shown or logged', async () => {
    jest.spyOn(Share, 'share').mockRejectedValue(new Error(PHRASE));
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const view = await open({ showShareOption: true });
    await fireEvent.press(view.getByText('Share'));
    await act(async () => alert.mock.calls[0][2][1].onPress());
    expect(JSON.stringify(log.mock.calls)).not.toContain('abandon');
    expect(alert.mock.calls.slice(1)).toEqual([
      [
        "Couldn't Share",
        "Your recovery phrase wasn't shared. Try again, or write it down.",
      ],
    ]);
  });

  it('says nothing when the share sheet is dismissed, or fails after the phrase is gone', async () => {
    const share = jest.spyOn(Share, 'share').mockResolvedValueOnce({
      action: Share.dismissedAction,
      activityType: undefined,
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const view = await open({ showShareOption: true });
    await fireEvent.press(view.getByText('Share'));
    const shareAnyway = alert.mock.calls[0][2][1].onPress;
    await act(async () => shareAnyway());
    let fail!: (error: Error) => void;
    share.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    await act(async () => void shareAnyway());
    await view.unmount();
    await act(async () => fail(new Error(PHRASE)));
    expect(share).toHaveBeenCalledTimes(2);
    expect(alert).toHaveBeenCalledTimes(1);
  });
});
