import React from 'react';
import { Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { NativeModal } from '../NativeModal';

const nativeModal = () =>
  screen.container.queryAll((node) => node.type === 'Modal')[0];
const modal = (visible: boolean) => (
  <NativeModal visible={visible}>
    <Text>Content</Text>
  </NativeModal>
);

it('on iOS a window told to close while it opens stays open, empty, until it has shown', async () => {
  const { rerender } = await render(modal(true));
  expect(screen.getByText('Content')).toBeTruthy();

  await rerender(modal(false));
  expect(nativeModal()?.props.visible).toBe(true);
  expect(nativeModal().children).toHaveLength(0);

  await act(async () => nativeModal().props.onShow());
  // The mocked Modal renders nothing once it gets visible=false.
  expect(nativeModal()).toBeUndefined();
});

it('on iOS a window that never shows is given up after 5 s, and can open again', async () => {
  jest.useFakeTimers();
  try {
    const { rerender } = await render(modal(true));
    await rerender(modal(false));
    await act(async () => jest.advanceTimersByTime(4999));
    expect(nativeModal()?.props.visible).toBe(true);
    await act(async () => jest.advanceTimersByTime(1));
    expect(nativeModal()).toBeUndefined();

    await rerender(modal(true));
    expect(nativeModal()?.props.visible).toBe(true);
    expect(screen.getByText('Content')).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
});
