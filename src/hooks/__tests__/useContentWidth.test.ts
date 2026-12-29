import { renderHook } from '@testing-library/react-native';
import {
  contentWidthFor,
  useContentWidth,
  useFullWidthBar,
} from '../useContentWidth';

let mockWidth = 1032;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: mockWidth, height: 1366, scale: 2, fontScale: 1 }),
}));

it.each([
  [390, 390],
  [640, 640],
  [1032, 640],
])('maps a %i-point window to %i points of content', (width, expected) => {
  expect(contentWidthFor(width)).toBe(expected);
});

it('updates the content width when the window shrinks to phone size', async () => {
  mockWidth = 1032;
  const { result, rerender } = await renderHook(useContentWidth);
  expect(result.current).toBe(640);
  mockWidth = 430;
  await rerender(undefined);
  expect(result.current).toBe(430);
});

it('runs a bar to the window edges on a wide window only', async () => {
  mockWidth = 1032;
  const { result, rerender } = await renderHook(() => useFullWidthBar(20));
  expect(result.current).toEqual({
    marginHorizontal: -196,
    paddingHorizontal: 216,
  });
  mockWidth = 390;
  await rerender(undefined);
  expect(result.current).toBeUndefined();
});
