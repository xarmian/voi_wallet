import React from 'react';
import { AccessibilityInfo, Platform } from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import { act, render, renderHook } from '@testing-library/react-native';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import { useStatusAnnouncement } from '../useStatusAnnouncement';

const speak = jest.mocked(
  AccessibilityInfo.announceForAccessibilityWithOptions
);
const spoken = () => speak.mock.calls.map(([text]) => text);

function createScreen(focused = true) {
  const listeners = {
    focus: new Set<() => void>(),
    blur: new Set<() => void>(),
  };
  return {
    navigation: {
      isFocused: () => focused,
      addListener: (event: 'focus' | 'blur', listener: () => void) => {
        listeners[event].add(listener);
        return () => listeners[event].delete(listener);
      },
    },
    setFocused: (next: boolean) =>
      act(async () => {
        focused = next;
        listeners[next ? 'focus' : 'blur'].forEach((listener) => listener());
      }),
    listenerCount: () => listeners.focus.size + listeners.blur.size,
  };
}

type Props = { message: string | null; occurrence?: number };
const renderInside = (
  screen: ReturnType<typeof createScreen> | null,
  initialProps: Props
) =>
  renderHook(
    ({ message, occurrence }: Props) =>
      useStatusAnnouncement(message, occurrence),
    {
      initialProps,
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <NavigationContext.Provider
          value={
            (screen?.navigation ?? undefined) as unknown as React.ContextType<
              typeof NavigationContext
            >
          }
        >
          {children}
        </NavigationContext.Provider>
      ),
    }
  );
const cover = (next: boolean) => act(async () => setCovered(next));

afterEach(() => {
  resetCoverForTests();
  jest.restoreAllMocks();
});

it('speaks a message once when it appears, behind what is being read', async () => {
  const hook = await renderInside(createScreen(), { message: null });
  expect(speak).not.toHaveBeenCalled();
  await hook.rerender({ message: 'A' });
  expect(speak.mock.calls).toEqual([['A', { queue: true }]]);
  await hook.rerender({ message: 'A' });
  expect(spoken()).toEqual(['A']);
});

it('speaks again for new text, a new occurrence, and a message that came back', async () => {
  const hook = await renderInside(createScreen(), {
    message: 'A',
    occurrence: 1,
  });
  await hook.rerender({ message: 'B', occurrence: 1 });
  expect(spoken()).toEqual(['A', 'B']);
  await hook.rerender({ message: 'B', occurrence: 2 });
  expect(spoken()).toEqual(['A', 'B', 'B']);
  await hook.rerender({ message: null, occurrence: 2 });
  await hook.rerender({ message: 'B', occurrence: 2 });
  expect(spoken()).toEqual(['A', 'B', 'B', 'B']);
});

it('waits for the lock cover to lift, then speaks once', async () => {
  setCovered(true);
  const hook = await renderInside(createScreen(), { message: 'A' });
  await hook.rerender({ message: 'B' });
  expect(speak).not.toHaveBeenCalled();
  await cover(false);
  expect(spoken()).toEqual(['B']);
  await cover(true);
  await cover(false);
  expect(spoken()).toEqual(['B']);
});

it('says nothing when the cover goes up in the same commit as the message', async () => {
  const screen = createScreen();
  const Message = ({ message }: Props) => {
    useStatusAnnouncement(message);
    return null;
  };
  // The lock boundary raises the cover in a layout effect, after its screens
  // have rendered.
  const Boundary = ({ locked }: { locked: boolean }) => {
    React.useLayoutEffect(() => setCovered(locked), [locked]);
    return (
      <NavigationContext.Provider
        value={
          screen.navigation as unknown as React.ContextType<
            typeof NavigationContext
          >
        }
      >
        <Message message={locked ? 'A' : null} />
      </NavigationContext.Provider>
    );
  };
  const view = await render(<Boundary locked={false} />);
  await view.rerender(<Boundary locked />);
  expect(speak).not.toHaveBeenCalled();
  await cover(false);
  expect(spoken()).toEqual(['A']);
});

it('waits for the screen to be focused, then speaks once', async () => {
  const screen = createScreen(false);
  const hook = await renderInside(screen, { message: 'A' });
  expect(speak).not.toHaveBeenCalled();
  await screen.setFocused(true);
  expect(spoken()).toEqual(['A']);
  await screen.setFocused(false);
  await screen.setFocused(true);
  expect(spoken()).toEqual(['A']);
  await hook.unmount();
  expect(screen.listenerCount()).toBe(0);
});

it('needs both the focus and the cover lifted', async () => {
  setCovered(true);
  const screen = createScreen(false);
  await renderInside(screen, { message: 'A' });
  await screen.setFocused(true);
  expect(speak).not.toHaveBeenCalled();
  await screen.setFocused(false);
  await cover(false);
  expect(speak).not.toHaveBeenCalled();
  await screen.setFocused(true);
  expect(spoken()).toEqual(['A']);
});

it('says nothing about a message that went away while hidden', async () => {
  const screen = createScreen(false);
  const hook = await renderInside(screen, { message: 'A' });
  await hook.rerender({ message: null });
  await screen.setFocused(true);
  expect(speak).not.toHaveBeenCalled();
});

it('speaks outside a navigator even while covered', async () => {
  setCovered(true);
  await renderInside(null, { message: 'A' });
  expect(spoken()).toEqual(['A']);
});

it('says nothing on Android, where a live region speaks', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const hook = await renderInside(createScreen(), { message: 'A' });
  await hook.rerender({ message: 'B' });
  expect(speak).not.toHaveBeenCalled();
});
