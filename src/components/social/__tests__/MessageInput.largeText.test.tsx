import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { MAX_GROUP_TEXT_BYTES } from '@/services/messaging/groups/types';
import { MAX_MESSAGE_LENGTH } from '@/services/messaging/types';
import MessageInput, {
  COMPOSER_MAX_FONT_SCALE,
  FEE_LINE_MAX_FONT_SCALE,
} from '../MessageInput';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 375,
    height: 667,
    scale: 2,
    fontScale: mockFontScale,
  }),
}));

const groupFee =
  "This message costs 0.002 VOI, because the group's key needs an update.";
const limit = {
  max: MAX_GROUP_TEXT_BYTES,
  measure: (text: string) => new TextEncoder().encode(text).length,
};

it('limits fee text to 1.5x and composer text to 2x', () => {
  expect(FEE_LINE_MAX_FONT_SCALE).toBe(1.5);
  expect(COMPOSER_MAX_FONT_SCALE).toBe(2);
});

describe.each([
  // Literal values, so the test fails if the caps are dropped along with the
  // constants.
  { fontScale: 3.1, feeScale: 1.5, composerScale: 2 },
  { fontScale: 1, feeScale: undefined, composerScale: undefined },
  { fontScale: 0.85, feeScale: undefined, composerScale: undefined },
])('at font scale $fontScale', ({ fontScale, feeScale, composerScale }) => {
  beforeEach(() => {
    mockFontScale = fontScale;
  });

  it('scales the full group fee, message field, and byte counter', async () => {
    const view = await render(
      <ThemeProvider>
        <MessageInput
          onSend={jest.fn()}
          isSending={false}
          fee={2000n}
          feeNote={groupFee}
          limit={limit}
        />
      </ThemeProvider>
    );
    const input = view.getByPlaceholderText('Type a message...');
    await fireEvent.changeText(input, 'a'.repeat(limit.max - 99));
    const fee = view.getByText(groupFee);
    const counter = view.getByText('99 bytes left');
    expect(fee.props.numberOfLines).toBeUndefined();
    expect(fee.props.adjustsFontSizeToFit).toBeUndefined();
    expect(fee.props.maxFontSizeMultiplier).toBe(feeScale);
    expect(input.props.maxFontSizeMultiplier).toBe(composerScale);
    expect(counter.props.maxFontSizeMultiplier).toBe(composerScale);
  });

  it('scales the direct chat fee error and retry link together', async () => {
    const view = await render(
      <ThemeProvider>
        <MessageInput
          onSend={jest.fn()}
          isSending={false}
          fee="unavailable"
          onRetryFee={jest.fn()}
        />
      </ThemeProvider>
    );
    const fee = view.getByText("Couldn't check the message fee.");
    const retry = view.getByText('Try again');
    const input = view.getByPlaceholderText('Type a message...');
    const length = MAX_MESSAGE_LENGTH - 99;
    await fireEvent.changeText(input, 'a'.repeat(length));
    const counter = view.getByText(`${length}/${MAX_MESSAGE_LENGTH}`);
    expect(fee.props.maxFontSizeMultiplier).toBe(feeScale);
    expect(retry.props.maxFontSizeMultiplier).toBe(feeScale);
    expect(input.props.maxFontSizeMultiplier).toBe(composerScale);
    expect(counter.props.maxFontSizeMultiplier).toBe(composerScale);
  });
});

it('keeps the full chat key error readable at the largest text size', async () => {
  mockFontScale = 3.1;
  const error =
    "Couldn't check everyone's chat keys. Check your connection and try again. Nothing was sent.";
  const view = await render(
    <ThemeProvider>
      <MessageInput
        onSend={jest.fn()}
        isSending={false}
        fee="unavailable"
        feeNote={error}
        limit={limit}
      />
    </ThemeProvider>
  );
  const fee = view.getByText(error);
  expect(fee.props.numberOfLines).toBeUndefined();
  expect(fee.props.adjustsFontSizeToFit).toBeUndefined();
  expect(fee.props.maxFontSizeMultiplier).toBe(1.5);
});
