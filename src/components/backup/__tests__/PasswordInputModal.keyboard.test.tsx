import React from 'react';
import {
  DeviceEventEmitter,
  Platform,
  TextInput,
  View,
  type HostInstance,
  type MeasureInWindowOnSuccessCallback,
} from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

// The real library component, except that it records scrollIntoView.
const mockScrollIntoView = jest.fn();
jest.mock('react-native-keyboard-aware-scroll-view', () => {
  const { KeyboardAwareScrollView: Actual } = jest.requireActual(
    'react-native-keyboard-aware-scroll-view'
  );
  class KeyboardAwareScrollView extends Actual {
    scrollIntoView = mockScrollIntoView;
  }
  return { KeyboardAwareScrollView };
});
jest.mock('@/hooks/useCoverPaused', () => ({ useCoverPaused: () => false }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({
  Ionicons: ({ name }: { name: string }) =>
    require('react').createElement(require('react-native').Text, null, name),
}));
jest.mock('@/services/backup', () => ({
  validatePasswordStrength: () => ({ isValid: true, feedback: [], score: 4 }),
  getPasswordStrengthLabel: () => '',
  getPasswordStrengthColor: () => 'green',
}));

import PasswordInputModal from '../PasswordInputModal';

describe('PasswordInputModal with the iOS keyboard', () => {
  beforeEach(() => {
    mockScrollIntoView.mockClear();
    jest.replaceProperty(Platform, 'OS', 'ios');
  });

  afterEach(async () => {
    await act(async () => {
      DeviceEventEmitter.emit('keyboardDidHide', {});
    });
    jest.restoreAllMocks();
  });

  it.each([
    ['enter', 'Password', 'Decrypt'],
    ['create', 'Password', 'Create Backup'],
    ['create', 'Confirm password', 'Create Backup'],
  ] as const)(
    'mode %s: keeps the buttons row visible with the %s field',
    async (mode, placeholder, confirmLabel) => {
      const screen = await render(
        <PasswordInputModal
          visible
          mode={mode}
          onConfirm={jest.fn()}
          onCancel={jest.fn()}
        />
      );
      // The focused field ends at 540 and the measured view at 620.
      const focused = {
        measureInWindow: (answer: MeasureInWindowOnSuccessCallback) =>
          answer(10, 500, 300, 40),
      } as HostInstance;
      jest
        .spyOn(TextInput.State, 'currentlyFocusedInput')
        .mockReturnValue(focused);
      const measure = jest
        .spyOn(View.prototype, 'measureInWindow')
        .mockImplementation((answer) =>
          (answer as MeasureInWindowOnSuccessCallback)(10, 560, 300, 60)
        );

      await fireEvent(screen.getByPlaceholderText(placeholder), 'focus');
      expect(mockScrollIntoView).not.toHaveBeenCalled();
      await act(async () => {
        DeviceEventEmitter.emit('keyboardDidShow', {
          endCoordinates: { screenY: 480, height: 320 },
        });
      });

      expect(mockScrollIntoView).toHaveBeenCalledTimes(1);
      const [target, { getScrollPosition }] = mockScrollIntoView.mock.calls[0];
      expect(target).toBe(focused);
      // 130 for the field with its margin and 80 for the buttons row.
      expect(
        getScrollPosition(
          { x: 0, y: 100, width: 400, height: 700 },
          { x: 10, y: 500, width: 300, height: 40 },
          { x: 0, y: 0 }
        )
      ).toEqual({ x: 0, y: 210, animated: true });

      // The measured view is the row that holds exactly the two buttons.
      expect(measure).toHaveBeenCalledTimes(1);
      expect(measure.mock.contexts[0]).toMatchObject({
        props: {
          collapsable: false,
          children: [
            { props: { children: { props: { children: 'Cancel' } } } },
            { props: { accessibilityLabel: confirmLabel } },
          ],
        },
      });
    }
  );
});
