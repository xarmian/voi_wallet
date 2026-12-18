import { act, screen } from '@testing-library/react-native';
import { DeviceEventEmitter, Platform } from 'react-native';

export async function expectTabKeyboardSpacer(restingHeight: number) {
  const spacer = screen.getByTestId('tab-keyboard-spacer');
  const ios = Platform.OS === 'ios';
  expect(spacer).toHaveStyle({ height: restingHeight });
  await act(async () => {
    DeviceEventEmitter.emit(ios ? 'keyboardWillShow' : 'keyboardDidShow', {
      endCoordinates: { screenY: 480, height: 320 },
    });
  });
  try {
    expect(spacer).toHaveStyle({ height: 0 });
  } finally {
    await act(async () => {
      DeviceEventEmitter.emit(ios ? 'keyboardWillHide' : 'keyboardDidHide', {});
    });
  }
  expect(spacer).toHaveStyle({ height: restingHeight });
}
