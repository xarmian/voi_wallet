import React from 'react';
import { Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import WholeWordText, { splitsWord } from '../WholeWordText';

let mockFontScale = 3;
let mockWidth = 375;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: mockWidth,
    height: 812,
    scale: 3,
    fontScale: mockFontScale,
  }),
}));

beforeEach(() => {
  mockFontScale = 3;
  mockWidth = 375;
});

function lines(...parts: string[]) {
  return parts.map((text) => ({ text }));
}

describe('splitsWord', () => {
  it.each([
    { parts: ['Wallet Locke', 'd'], source: 'Wallet Locked', split: true },
    { parts: ['Wallet ', 'Locked'], source: 'Wallet Locked', split: false },
    { parts: ['Wallet', 'Locked'], source: 'Wallet Locked', split: false },
    { parts: ['Wallet', 'Locke', 'd'], source: 'Wallet  Locked', split: true },
    { parts: ['Air-', 'gapped'], source: 'Air-gapped', split: false },
    { parts: ['A/', 'B'], source: 'A/B', split: false },
    { parts: ['7DBIG5...XR', 'Y4'], source: '7DBIG5...XRY4', split: true },
    { parts: ['Jos', 'é'], source: 'José', split: true },
    { parts: ['Locke', 'd'], source: null, split: true },
    { parts: ['Wallet ', 'Locked'], source: null, split: false },
    { parts: ['Air-', 'gapped'], source: null, split: false },
    { parts: ['Voi Netw…'], source: 'Voi Network', split: false },
    {
      parts: ['Checking statu', 's…'],
      source: 'Checking status…',
      split: true,
    },
    {
      parts: ['Checking ', 'status…'],
      source: 'Checking status…',
      split: false,
    },
    { parts: ['日本', '語'], source: '日本語', split: false },
    { parts: ['ありが', 'とう'], source: 'ありがとう', split: false },
    { parts: ['Wait…', 'done'], source: 'Wait…done', split: false },
    { parts: ['Привет', 'мир'], source: 'Приветмир', split: true },
    { parts: ['Voi Net', 'wo…'], source: 'Voi Network', split: false },
    { parts: ['Voi Net', 'wo…'], source: null, split: true },
    { parts: ['Other', 'text'], source: 'Wallet Locked', split: false },
  ])('checks $parts against $source', ({ parts, source, split }) => {
    expect(splitsWord(lines(...parts), source)).toBe(split);
  });
});

const splitEvent = { nativeEvent: { lines: lines('Wallet Locke', 'd') } };
const wholeEvent = { nativeEvent: { lines: lines('Wallet', 'Locked') } };

function label() {
  return screen.getByTestId('label');
}

it.each([1, 0.9])('passes props through at font scale %s', async (scale) => {
  mockFontScale = scale;
  const onTextLayout = jest.fn();
  const { rerender } = await render(
    <WholeWordText testID="label" onTextLayout={onTextLayout}>
      Wallet Locked
    </WholeWordText>
  );
  expect(label().props.maxFontSizeMultiplier).toBeUndefined();
  expect(label().props.onTextLayout).toBe(onTextLayout);
  await fireEvent(label(), 'textLayout', splitEvent);
  expect(onTextLayout).toHaveBeenCalledWith(splitEvent);
  await rerender(
    <WholeWordText testID="label" maxFontSizeMultiplier={2}>
      Wallet Locked
    </WholeWordText>
  );
  expect(label().props.maxFontSizeMultiplier).toBe(2);
  expect(label().props.onTextLayout).toBeUndefined();
});

it('steps down only on splits, stops at 1, and forwards every layout event', async () => {
  const onTextLayout = jest.fn();
  await render(
    <WholeWordText testID="label" onTextLayout={onTextLayout}>
      Wallet Locked
    </WholeWordText>
  );
  expect(label().props.maxFontSizeMultiplier).toBeUndefined();
  await fireEvent(label(), 'textLayout', splitEvent);
  expect(label().props.maxFontSizeMultiplier).toBe(2.55);
  await fireEvent(label(), 'textLayout', wholeEvent);
  expect(label().props.maxFontSizeMultiplier).toBe(2.55);
  let expected = 2.55;
  for (let i = 0; i < 7; i++) {
    await fireEvent(label(), 'textLayout', splitEvent);
    expected = Math.max(1, expected * 0.85);
    expect(label().props.maxFontSizeMultiplier).toBe(expected);
  }
  expect(label().props.maxFontSizeMultiplier).toBe(1);
  expect(onTextLayout).toHaveBeenCalledTimes(9);
  expect(onTextLayout.mock.calls[0][0]).toBe(splitEvent);
  expect(onTextLayout.mock.calls[1][0]).toBe(wholeEvent);
});

it.each([
  [2, 1.7],
  [4, 2.55],
  [0, 2.55],
  [1, 1],
])('respects a caller multiplier of %s', async (limit, expected) => {
  await render(
    <WholeWordText testID="label" maxFontSizeMultiplier={limit}>
      Wallet Locked
    </WholeWordText>
  );
  await fireEvent(label(), 'textLayout', splitEvent);
  expect(label().props.maxFontSizeMultiplier).toBe(expected);
});

it('honors a lower caller limit after fitting', async () => {
  const title = (limit: number) => (
    <WholeWordText testID="label" maxFontSizeMultiplier={limit}>
      Wallet Locked
    </WholeWordText>
  );
  const { rerender } = await render(title(3));
  await fireEvent(label(), 'textLayout', splitEvent);
  await rerender(title(2));
  expect(label().props.maxFontSizeMultiplier).toBe(2);
  await fireEvent(label(), 'textLayout', splitEvent);
  expect(label().props.maxFontSizeMultiplier).toBe(1.7);
});

it('resets the cap when the text, width, or font scale changes', async () => {
  const title = (count: number) => (
    <WholeWordText testID="label">Wallet {count}</WholeWordText>
  );
  const { rerender } = await render(title(12));
  await fireEvent(label(), 'textLayout', {
    nativeEvent: { lines: lines('Wallet', '12') },
  });
  expect(label().props.maxFontSizeMultiplier).toBeUndefined();
  await fireEvent(label(), 'textLayout', {
    nativeEvent: { lines: lines('Wallet 1', '2') },
  });
  expect(label().props.maxFontSizeMultiplier).toBe(2.55);
  await rerender(title(13));
  expect(label().props.maxFontSizeMultiplier).toBeUndefined();
  const event = { nativeEvent: { lines: lines('Wallet 1', '3') } };
  await fireEvent(label(), 'textLayout', event);
  expect(label().props.maxFontSizeMultiplier).toBe(2.55);
  mockWidth = 812;
  await rerender(title(13));
  expect(label().props.maxFontSizeMultiplier).toBeUndefined();
  await fireEvent(label(), 'textLayout', event);
  expect(label().props.maxFontSizeMultiplier).toBe(2.55);
  mockFontScale = 2;
  await rerender(title(13));
  expect(label().props.maxFontSizeMultiplier).toBeUndefined();
});

it('reads nested text as one source and resets when the nested text changes', async () => {
  const title = (name: string) => (
    <WholeWordText testID="label">
      To: <Text>{name}</Text>
    </WholeWordText>
  );
  const { rerender } = await render(title('Wallet Locked'));
  await fireEvent(label(), 'textLayout', {
    nativeEvent: { lines: lines('To: Wallet ', 'Locked') },
  });
  expect(label().props.maxFontSizeMultiplier).toBeUndefined();
  await fireEvent(label(), 'textLayout', {
    nativeEvent: { lines: lines('To: Wallet Locke', 'd') },
  });
  expect(label().props.maxFontSizeMultiplier).toBe(2.55);
  await rerender(title('Other'));
  expect(label().props.maxFontSizeMultiplier).toBeUndefined();
  await rerender(title('Other'));
  expect(label().props.maxFontSizeMultiplier).toBeUndefined();
});

it('reads a nested WholeWordText as part of the source', async () => {
  const title = (name: string) => (
    <WholeWordText testID="label">
      To: <WholeWordText>{name}</WholeWordText>
    </WholeWordText>
  );
  const { rerender } = await render(title('Wallet Locked'));
  await fireEvent(label(), 'textLayout', {
    nativeEvent: { lines: lines('To: Wallet Locke', 'd') },
  });
  expect(label().props.maxFontSizeMultiplier).toBe(2.55);
  await rerender(title('Other'));
  expect(label().props.maxFontSizeMultiplier).toBeUndefined();
});
