// Covers clearing a revealed phrase and ignoring pending mount authentication after cover.
import { Alert, Share } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useSecureScreen } from '@/hooks/useSecureScreen';
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';

let mockCovered = false;
const mockGoBack = jest.fn();
const mockNavigation = { goBack: mockGoBack };
const mockAccount = { address: 'test-address', type: 'standard' };
const mockAccounts = [mockAccount];
jest.mock('@/hooks/useCoverPaused', () => ({
  useCoverPaused: () => mockCovered,
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useRoute: () => ({ params: {} }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockAccount,
  useAccounts: () => mockAccounts,
}));
jest.mock('@/store/useFreshRekeyCheck', () => ({
  useFreshRekeyCheck: () => ({ allSelf: true }),
}));
jest.mock('@/store/rekeyDisplayStatus', () => ({
  useRekeyDisplayDelegatedAnywhere: () => false,
}));
jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: jest.fn() }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: { revealMnemonic: jest.fn(async () => 'synthetic-phrase') },
}));
jest.mock('@/services/secure/freshAuth', () => ({
  withFreshAuth: jest.fn(
    async (_purpose: string, body: () => Promise<string>) => body()
  ),
  FreshAuthError: class extends Error {},
}));
jest.mock('@/utils/clipboardAutoClear', () => ({
  scheduleClipboardClear: jest.fn(),
}));
import ShowRecoveryPhraseScreen from '../ShowRecoveryPhraseScreen';
import { withFreshAuth } from '@/services/secure/freshAuth';

it.each([true, false])(
  'DEFECT: revealed phrase after cover=%s',
  async (cover) => {
    mockCovered = false;
    const view = await render(<ShowRecoveryPhraseScreen />);
    await fireEvent.press(view.getByText('Reveal'));
    expect(view.getByText('synthetic-phrase')).toBeTruthy();
    expect(view.getByText('Hide')).toBeTruthy();
    if (cover) {
      mockCovered = true;
      await view.rerender(<ShowRecoveryPhraseScreen />);
      expect(view.queryByText('synthetic-phrase')).toBeNull();
      mockCovered = false;
      await view.rerender(<ShowRecoveryPhraseScreen />);
      expect(view.queryByText('synthetic-phrase')).toBeNull();
      expect(view.getByText('Reveal')).toBeTruthy();
      await fireEvent.press(view.getByText('Reveal'));
      expect(view.queryByText('synthetic-phrase')).toBeNull();
      expect(withFreshAuth).toHaveBeenCalledTimes(1);
      expect(mockGoBack).toHaveBeenCalledTimes(1);
    } else {
      expect(view.getByText('synthetic-phrase')).toBeTruthy();
      expect(view.getByText('Hide')).toBeTruthy();
      expect(mockGoBack).not.toHaveBeenCalled();
      expect(withFreshAuth).toHaveBeenCalledTimes(1);
    }
  }
);

it.each([true, false])(
  'REGRESSION: pending fresh auth resolves after cover=%s',
  async (cover) => {
    mockCovered = false;
    let finish!: (phrase: string) => void;
    let signal: AbortSignal | undefined;
    jest
      .mocked(withFreshAuth)
      .mockImplementationOnce((_purpose, _body, options) => {
        signal = options?.signal;
        return new Promise((resolve) => {
          finish = resolve;
        });
      });
    const view = await render(<ShowRecoveryPhraseScreen />);
    expect(withFreshAuth).toHaveBeenCalledTimes(1);
    expect(view.getByText('Loading recovery phrase...')).toBeTruthy();
    // Authentication starts on mount; Reveal is absent while it is pending.
    expect(view.queryByText('Reveal')).toBeNull();
    if (cover) {
      mockCovered = true;
      await view.rerender(<ShowRecoveryPhraseScreen />);
      expect(signal?.aborted).toBe(true);
      mockCovered = false;
      await view.rerender(<ShowRecoveryPhraseScreen />);
    }
    await act(async () => finish('synthetic-phrase'));
    await fireEvent.press(view.getByText('Reveal'));
    if (cover) {
      expect(view.queryByText('synthetic-phrase')).toBeNull();
      expect(mockGoBack).toHaveBeenCalledTimes(1);
    } else {
      expect(view.getByText('synthetic-phrase')).toBeTruthy();
      expect(mockGoBack).not.toHaveBeenCalled();
      expect(signal?.aborted).toBe(false);
    }
  }
);

it('guards the screen and gates copy and sharing behind reveal', async () => {
  mockCovered = false;
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const share = jest
    .spyOn(Share, 'share')
    .mockResolvedValue({
      action: Share.dismissedAction,
      activityType: undefined,
    });
  const copy = jest.spyOn(Clipboard, 'setStringAsync').mockResolvedValue(true);
  try {
    const view = await render(<ShowRecoveryPhraseScreen />);
    expect(useSecureScreen).toHaveBeenCalled();
    expect(view.queryByText('Copy to Clipboard')).toBeNull();
    await fireEvent.press(view.getByText('Reveal'));
    await fireEvent.press(view.getByText('Copy to Clipboard'));
    expect(copy).toHaveBeenCalledWith('synthetic-phrase');
    expect(view.getByText('Copied!')).toBeTruthy();
    await fireEvent.press(view.getByText('Share'));
    expect(share).not.toHaveBeenCalled();
    const warning = alert.mock.calls.find(
      ([title]) => title === 'Security Warning'
    );
    await warning?.[2]
      ?.find((button) => button.text === 'Share Anyway')
      ?.onPress?.();
    expect(share).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('synthetic-phrase'),
      })
    );
    await fireEvent.press(view.getByText('Hide'));
    expect(view.queryByText('Share')).toBeNull();
  } finally {
    copy.mockRestore();
    share.mockRestore();
    alert.mockRestore();
  }
});
