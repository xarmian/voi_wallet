import { act, fireEvent } from '@testing-library/react-native';

export async function holdApproval(button: Parameters<typeof fireEvent>[0]) {
  jest.useFakeTimers();
  try {
    await fireEvent(button, 'pressIn');
    await act(() => {
      jest.advanceTimersByTime(950);
    });
    await fireEvent(button, 'pressOut');
    await fireEvent.press(button);
  } finally {
    jest.useRealTimers();
  }
}
