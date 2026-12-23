import React from 'react';
import {
  DeviceEventEmitter,
  KeyboardAvoidingView,
  Platform,
  Text,
  TextInput,
  View,
  type MeasureInWindowOnSuccessCallback,
} from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { KeyboardAwareScrollView as KeyboardAwareScrollViewLib } from 'react-native-keyboard-aware-scroll-view';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import KeyboardAwareScrollView, {
  getFocusedInputScrollPosition,
} from '../KeyboardAwareScrollView';

jest.mock('@/hooks/useThemedStyles', () => ({ useThemeColors: () => ({}) }));
const mockScrollIntoView = jest.fn();
jest.mock('react-native-keyboard-aware-scroll-view', () => {
  const React = require('react');
  const { ScrollView } = require('react-native');
  class KeyboardAwareScrollView extends React.Component {
    scrollIntoView = mockScrollIntoView;
    render() {
      return <ScrollView {...this.props} />;
    }
  }
  return { KeyboardAwareScrollView };
});

afterEach(() => jest.restoreAllMocks());

const parent = { x: 0, y: 100, width: 400, height: 700 };
const field = { x: 10, y: 500, width: 300, height: 40 };
const offset = { x: 0, y: 30 };

describe('getFocusedInputScrollPosition', () => {
  it('adds the overflow and margin to the current offset', () => {
    expect(
      getFocusedInputScrollPosition(parent, field, offset, 480, 40)
    ).toEqual({ x: 0, y: 130, animated: true });
  });

  it('keeps the current offset for a visible field', () => {
    expect(
      getFocusedInputScrollPosition(parent, field, offset, 580, 40)
    ).toEqual({ x: 0, y: 30, animated: false });
  });

  it('uses the pinned footer top when it is above the keyboard', () => {
    const pinned = { ...parent, height: 420 };
    expect(
      getFocusedInputScrollPosition(pinned, field, offset, 600, 40)
    ).toEqual({ x: 0, y: 90, animated: true });
  });

  it.each([480, 600])('clamps negative offsets with keyboard top %i', (top) => {
    const overscroll = { x: 0, y: -120 };
    expect(
      getFocusedInputScrollPosition(parent, field, overscroll, top, 40).y
    ).toBe(0);
  });

  it.each([
    ['scrolls far enough to show the extent', 480, 80, 210, true],
    ['shows a covered extent below a visible field', 600, 80, 90, true],
    ['keeps the offset when the extent is visible', 700, 80, 30, false],
    ['keeps the top of the field at the margin', 480, 400, 390, true],
  ])('%s', (_name, top, extent, y, animated) => {
    expect(
      getFocusedInputScrollPosition(parent, field, offset, top, 40, extent)
    ).toEqual({ x: 0, y, animated });
  });

  it('scrolls a tall field by its own overflow even past the margin', () => {
    const tall = { ...field, y: 150, height: 400 };
    expect(
      getFocusedInputScrollPosition(parent, tall, offset, 480, 40, 80)
    ).toEqual({ x: 0, y: 140, animated: true });
  });

  it.each([480, 580])(
    'an extent of 0 changes nothing with keyboard top %i',
    (top) => {
      expect(
        getFocusedInputScrollPosition(parent, field, offset, top, 40, 0)
      ).toEqual(getFocusedInputScrollPosition(parent, field, offset, top, 40));
    }
  );
});

describe('focused input scrolling', () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'ios');
  });

  async function keyboard(
    event:
      | 'keyboardWillShow'
      | 'keyboardWillHide'
      | 'keyboardDidShow'
      | 'keyboardDidHide',
    screenY = 480
  ) {
    await act(async () => {
      DeviceEventEmitter.emit(event, {
        endCoordinates: { screenY, height: 800 - screenY },
      });
    });
  }

  afterEach(async () => {
    await keyboard('keyboardDidHide');
  });

  async function form(
    props: React.ComponentProps<typeof KeyboardAwareScrollView> = {},
    action?: React.ReactNode
  ) {
    const inputRef = React.createRef<React.ComponentRef<typeof TextInput>>();
    const view = await render(
      <KeyboardAwareScrollView testID="form" {...props}>
        <TextInput ref={inputRef} testID="input" />
        {action}
      </KeyboardAwareScrollView>
    );
    const input = view.getByTestId('input');
    const focused = jest
      .spyOn(TextInput.State, 'currentlyFocusedInput')
      .mockReturnValue(inputRef.current!);
    return {
      ...view,
      input,
      inputRef,
      focused,
      scroll: view.getByTestId('form'),
    };
  }

  it('disables the library’s automatic scrolling on iOS', async () => {
    const { scroll } = await form();
    expect(scroll.props.enableAutomaticScroll).toBe(false);
  });

  it.each([undefined, false])(
    'preserves Android automatic scrolling with enableAutomaticScroll=%s',
    async (value) => {
      jest.replaceProperty(Platform, 'OS', 'android');
      const { input, scroll } = await form({ enableAutomaticScroll: value });
      expect(scroll.props.enableAutomaticScroll).toBe(value ?? true);
      await fireEvent(input, 'focus');
      await keyboard('keyboardWillShow');
      await keyboard('keyboardDidShow');
      expect(scroll.props.contentInset).toBeUndefined();
      expect(mockScrollIntoView).not.toHaveBeenCalled();
    }
  );

  it('scrolls once when focus arrives before keyboardDidShow', async () => {
    const { input, inputRef } = await form();
    await fireEvent(input, 'focus');
    await keyboard('keyboardWillShow');
    expect(mockScrollIntoView).not.toHaveBeenCalled();
    await keyboard('keyboardDidShow');
    expect(mockScrollIntoView).toHaveBeenCalledTimes(1);
    const [element, options] = mockScrollIntoView.mock.calls[0];
    expect(element).toBe(inputRef.current);
    expect(options.getScrollPosition(parent, field, offset)).toEqual({
      x: 0,
      y: 130,
      animated: true,
    });
  });

  it('scrolls once when keyboardDidShow arrives before focus', async () => {
    const onFocus = jest.fn();
    const { input, inputRef } = await form({ onFocus });
    await keyboard('keyboardDidShow');
    expect(mockScrollIntoView).not.toHaveBeenCalled();
    await fireEvent(input, 'focus');
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(mockScrollIntoView).toHaveBeenCalledTimes(1);
    expect(mockScrollIntoView.mock.calls[0][0]).toBe(inputRef.current);
  });

  it('uses the new keyboard top when the frame changes', async () => {
    const { input } = await form();
    await fireEvent(input, 'focus');
    await keyboard('keyboardDidShow');
    await keyboard('keyboardDidShow', 450);
    expect(mockScrollIntoView).toHaveBeenCalledTimes(2);
    expect(
      mockScrollIntoView.mock.calls[1][1].getScrollPosition(
        parent,
        field,
        offset
      )
    ).toEqual({
      x: 0,
      y: 160,
      animated: true,
    });
  });

  it('excludes measured footer height from the pinned scroll margin', async () => {
    const { input, getByTestId } = await form({
      inTabScreen: true,
      footer: <Text>Submit</Text>,
      footerTestID: 'footer',
      extraHeight: 12,
      extraScrollHeight: 8,
    });
    await fireEvent(getByTestId('footer'), 'layout', {
      nativeEvent: { layout: { height: 72 } },
    });
    await keyboard('keyboardDidShow', 600);
    await fireEvent(input, 'focus');
    expect(mockScrollIntoView).toHaveBeenCalledTimes(1);
    const [, options] = mockScrollIntoView.mock.calls[0];
    expect(
      options.getScrollPosition({ ...parent, height: 420 }, field, offset)
    ).toEqual({
      x: 0,
      y: 70,
      animated: true,
    });
  });

  it('scrolls the focused field again when the footer grows while typing', async () => {
    const { input, inputRef, getByTestId } = await form({
      inTabScreen: true,
      footer: <Text>Submit</Text>,
      footerTestID: 'footer',
    });
    const footerLayout = (height: number) =>
      fireEvent(getByTestId('footer'), 'layout', {
        nativeEvent: { layout: { height } },
      });
    await footerLayout(72);
    expect(mockScrollIntoView).not.toHaveBeenCalled();
    await fireEvent(input, 'focus');
    await keyboard('keyboardDidShow');
    expect(mockScrollIntoView).toHaveBeenCalledTimes(1);
    await footerLayout(72);
    expect(mockScrollIntoView).toHaveBeenCalledTimes(1);
    await footerLayout(140);
    expect(mockScrollIntoView).toHaveBeenCalledTimes(2);
    expect(mockScrollIntoView.mock.calls[1][0]).toBe(inputRef.current);
    await keyboard('keyboardDidHide');
    await footerLayout(72);
    expect(mockScrollIntoView).toHaveBeenCalledTimes(2);
  });

  it('skips scrolling and insets when automatic scrolling is disabled', async () => {
    const { input, scroll } = await form({ enableAutomaticScroll: false });
    await fireEvent(input, 'focus');
    await keyboard('keyboardWillShow');
    await keyboard('keyboardDidShow');
    expect(scroll.props.contentInset).toBeUndefined();
    expect(mockScrollIntoView).not.toHaveBeenCalled();
  });

  it('ignores focus after keyboardDidHide', async () => {
    const { input } = await form();
    await keyboard('keyboardDidShow');
    await keyboard('keyboardDidHide');
    await fireEvent(input, 'focus');
    expect(mockScrollIntoView).not.toHaveBeenCalled();
  });

  it('forwards blur and forgets the blurred field', async () => {
    const onBlur = jest.fn();
    const { input, focused } = await form({ onBlur });
    await fireEvent(input, 'focus');
    focused.mockReturnValue(undefined);
    await fireEvent(input, 'blur');
    expect(onBlur).toHaveBeenCalledTimes(1);
    await keyboard('keyboardDidShow');
    expect(mockScrollIntoView).not.toHaveBeenCalled();
  });

  it('skips a recorded field that is no longer focused', async () => {
    const { input, focused } = await form();
    await fireEvent(input, 'focus');
    // Focus moved elsewhere (or the field unmounted) without a blur here.
    focused.mockReturnValue(
      {} as ReturnType<typeof TextInput.State.currentlyFocusedInput>
    );
    await keyboard('keyboardDidShow');
    expect(mockScrollIntoView).not.toHaveBeenCalled();
  });

  it('adds the keyboard inset only between keyboardWillShow and keyboardWillHide', async () => {
    const { scroll } = await form({ extraScrollHeight: 15 });
    expect(scroll.props).not.toHaveProperty('contentInset');
    await keyboard('keyboardWillShow');
    expect(scroll.props.contentInset).toEqual({ bottom: 335 });
    await keyboard('keyboardWillHide');
    expect(scroll.props).not.toHaveProperty('contentInset');
  });

  it('preserves a caller inset while the keyboard is shown', async () => {
    const { scroll } = await form({ contentInset: { bottom: 12 } });
    await keyboard('keyboardWillShow');
    expect(scroll.props.contentInset).toEqual({ bottom: 12 });
  });

  it('forwards the library instance to object and callback refs and clears them on unmount', async () => {
    const ref = React.createRef<KeyboardAwareScrollViewLib>();
    const { input, unmount } = await form({ ref });
    expect(ref.current).toBeInstanceOf(KeyboardAwareScrollViewLib);
    await fireEvent(input, 'focus');
    await unmount();
    expect(ref.current).toBeNull();
    await keyboard('keyboardDidShow');
    expect(mockScrollIntoView).not.toHaveBeenCalled();

    const callback = jest.fn();
    const second = await form({ ref: callback });
    expect(callback).toHaveBeenCalledWith(
      expect.any(KeyboardAwareScrollViewLib)
    );
    await second.unmount();
    expect(callback.mock.lastCall?.[0]).toBeNull();
  });

  describe('with a view to keep visible', () => {
    async function formWithAction() {
      const keepVisibleRef = React.createRef<React.ComponentRef<typeof View>>();
      const view = await form(
        { keepVisibleRef },
        <View ref={keepVisibleRef} collapsable={false} />
      );
      // The measurements stay unanswered until a test answers them. The preset
      // shares one mock between all views, so each view gets its own.
      const measureInput = jest.fn<void, [MeasureInWindowOnSuccessCallback]>();
      const measureAction = jest.fn<void, [MeasureInWindowOnSuccessCallback]>();
      view.inputRef.current!.measureInWindow = measureInput;
      keepVisibleRef.current!.measureInWindow = measureAction;
      const answer = (y = 560, height = 60) =>
        act(async () => {
          measureInput.mock.calls[0][0](10, 500, 300, 40);
          measureAction.mock.calls[0][0](10, y, 300, height);
        });
      return { ...view, measureInput, measureAction, answer };
    }

    const scrollPosition = () =>
      mockScrollIntoView.mock.calls[0][1].getScrollPosition(
        parent,
        field,
        offset
      );

    it('scrolls once by the measured distance below the field', async () => {
      const { input, inputRef, measureInput, measureAction, answer } =
        await formWithAction();
      await fireEvent(input, 'focus');
      expect(measureAction).not.toHaveBeenCalled();
      await keyboard('keyboardDidShow');
      expect(measureInput).toHaveBeenCalledTimes(1);
      expect(measureAction).toHaveBeenCalledTimes(1);
      expect(mockScrollIntoView).not.toHaveBeenCalled();
      await answer();
      expect(mockScrollIntoView).toHaveBeenCalledTimes(1);
      expect(mockScrollIntoView.mock.calls[0][0]).toBe(inputRef.current);
      expect(scrollPosition()).toEqual({ x: 0, y: 210, animated: true });
    });

    it.each([
      ['cannot be measured', 0, 0],
      ['is above the field', 300, 60],
    ])('scrolls the field alone when the view %s', async (_name, y, height) => {
      const { input, answer } = await formWithAction();
      await fireEvent(input, 'focus');
      await keyboard('keyboardDidShow');
      await answer(y, height);
      expect(mockScrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollPosition()).toEqual({ x: 0, y: 130, animated: true });
    });

    it('does not scroll when the field loses focus while measuring', async () => {
      const { input, focused, measureAction, answer } = await formWithAction();
      await fireEvent(input, 'focus');
      await keyboard('keyboardDidShow');
      expect(measureAction).toHaveBeenCalledTimes(1);
      focused.mockReturnValue(undefined);
      await answer();
      expect(mockScrollIntoView).not.toHaveBeenCalled();
    });

    it('does not scroll when the keyboard hides while measuring', async () => {
      const { input, measureAction, answer } = await formWithAction();
      await fireEvent(input, 'focus');
      await keyboard('keyboardDidShow');
      expect(measureAction).toHaveBeenCalledTimes(1);
      await keyboard('keyboardDidHide');
      await answer();
      expect(mockScrollIntoView).not.toHaveBeenCalled();
    });

    it('uses the keyboard top of the moment the measurements return', async () => {
      const { input, answer } = await formWithAction();
      await fireEvent(input, 'focus');
      await keyboard('keyboardDidShow');
      await keyboard('keyboardDidShow', 450);
      await answer();
      expect(scrollPosition()).toEqual({ x: 0, y: 240, animated: true });
    });

    it.each([
      ['no prop', undefined],
      ['an empty ref', { current: null }],
    ])('scrolls synchronously with %s', async (_name, keepVisibleRef) => {
      const { input, inputRef } = await form({ keepVisibleRef });
      const measureInput = jest.spyOn(inputRef.current!, 'measureInWindow');
      await fireEvent(input, 'focus');
      await act(async () => {
        DeviceEventEmitter.emit('keyboardDidShow', {
          endCoordinates: { screenY: 480, height: 320 },
        });
        expect(mockScrollIntoView).toHaveBeenCalledTimes(1);
      });
      expect(measureInput).not.toHaveBeenCalled();
      expect(scrollPosition()).toEqual({ x: 0, y: 130, animated: true });
    });

    it.each(['ios', 'android'] as const)(
      'keeps the ref from the library component on %s',
      async (os) => {
        jest.replaceProperty(Platform, 'OS', os);
        const { scroll } = await formWithAction();
        expect(scroll.props).not.toHaveProperty('keepVisibleRef');
      }
    );

    it('changes nothing on Android', async () => {
      jest.replaceProperty(Platform, 'OS', 'android');
      const { input, scroll, measureInput, measureAction } =
        await formWithAction();
      expect(scroll.props.enableAutomaticScroll).toBe(true);
      await fireEvent(input, 'focus');
      await keyboard('keyboardDidShow');
      expect(measureInput).not.toHaveBeenCalled();
      expect(measureAction).not.toHaveBeenCalled();
      expect(mockScrollIntoView).not.toHaveBeenCalled();
      expect(scroll.props.contentInset).toBeUndefined();
    });
  });
});

it('bounds the Android tab scroll viewport at the keyboard even for the last field', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const view = await render(
    <KeyboardAwareScrollView inTabScreen testID="form">
      <TextInput placeholder="Notes" />
    </KeyboardAwareScrollView>
  );
  // The top inset and header occupy the first 100 points of an 800-point screen.
  const frame = view.root!;
  await fireEvent(frame, 'layout', {
    persist: jest.fn(),
    nativeEvent: { layout: { x: 0, y: 100, width: 400, height: 700 } },
  });
  await act(async () => {
    DeviceEventEmitter.emit('keyboardDidShow', {
      endCoordinates: { screenY: 480, height: 286 },
    });
  });
  try {
    expect(frame).toHaveStyle({ height: 380, flex: 0 });
    expect(view.getByTestId('form').props.enableOnAndroid).toBe(false);
    expect(view.getByPlaceholderText('Notes')).toBeTruthy();
  } finally {
    await act(async () => {
      DeviceEventEmitter.emit('keyboardDidHide', {});
    });
  }
  expect(frame).toHaveStyle({ flex: 1 });
});

it.each([
  ['ios', true],
  ['ios', false],
  ['android', false],
] as const)(
  'preserves library scrolling on %s with inTabScreen=%s',
  async (os, inTabScreen) => {
    jest.replaceProperty(Platform, 'OS', os);
    const view = await render(
      <KeyboardAwareScrollView inTabScreen={inTabScreen} testID="form" />
    );
    const scroll = view.getByTestId('form');
    expect(view.root).toBe(scroll);
    expect(scroll.props.enableOnAndroid).toBe(true);
  }
);

describe.each(['ios', 'android'] as const)('footer on %s', (os) => {
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', os);
  });

  function pinned(
    props: Partial<React.ComponentProps<typeof KeyboardAwareScrollView>> = {}
  ) {
    return render(
      <TabBarInsets bottom={34}>
        <KeyboardAwareScrollView
          inTabScreen
          testID="form"
          footer={<Text>Submit</Text>}
          footerTestID="f"
          footerStyle={{ paddingTop: 8 }}
          {...props}
        >
          <Text>Field</Text>
        </KeyboardAwareScrollView>
      </TabBarInsets>
    );
  }

  it('puts the footer and tab spacer immediately after the scroll', async () => {
    const view = await pinned();
    const scroll = view.getByTestId('form');
    const footer = view.getByTestId('f');
    const spacer = view.getByTestId('tab-keyboard-spacer');
    const submit = view.getByText('Submit');
    expect(scroll).not.toContainElement(submit);
    expect(footer).toContainElement(submit);
    expect(footer).toHaveStyle({ paddingTop: 8 });
    expect(view.root!.children).toEqual([scroll, footer, spacer]);
    expect(spacer).toHaveStyle({ height: 110 });
  });

  it('compensates for the keyboard once around the scroll and footer', async () => {
    const view = await pinned();
    const frame = view.root!;
    const ios = os === 'ios';
    await fireEvent(frame, 'layout', {
      persist: jest.fn(),
      nativeEvent: { layout: { x: 0, y: 100, width: 400, height: 700 } },
    });
    await act(async () => {
      DeviceEventEmitter.emit(ios ? 'keyboardWillShow' : 'keyboardDidShow', {
        endCoordinates: { screenY: 480, height: ios ? 320 : 286 },
      });
    });
    try {
      const scroll = view.getByTestId('form');
      if (ios) {
        expect(frame).toHaveStyle({ paddingBottom: 320 });
        expect(scroll.props.contentInset).toEqual({ bottom: 0 });
      } else {
        expect(frame).toHaveStyle({ height: 380, flex: 0 });
        expect(scroll.props.enableOnAndroid).toBe(false);
      }
      expect(frame).toContainElement(view.getByTestId('f'));
      expect(view.getByTestId('tab-keyboard-spacer')).toHaveStyle({
        height: 0,
      });
    } finally {
      await act(async () => {
        DeviceEventEmitter.emit(
          ios ? 'keyboardWillHide' : 'keyboardDidHide',
          {}
        );
      });
    }
  });

  it('gives the vertical offset to the keyboard avoiding view only', async () => {
    const avoiding = jest.spyOn(KeyboardAvoidingView.prototype, 'render');
    const view = await pinned({ keyboardVerticalOffset: 40 });
    expect(avoiding.mock.contexts.at(-1)?.props.keyboardVerticalOffset).toBe(
      40
    );
    expect(view.getByTestId('form').props).not.toHaveProperty(
      'keyboardVerticalOffset'
    );
  });

  it('adds the measured footer to the platform extra height', async () => {
    const view = await pinned();
    await fireEvent(view.getByTestId('f'), 'layout', {
      nativeEvent: { layout: { height: 72 } },
    });
    expect(view.getByTestId('form').props.extraHeight).toBe(
      os === 'ios' ? 92 : 102
    );
  });

  it('rounds the footer height and honors caller overrides', async () => {
    const view = await pinned({ extraHeight: 0, contentInset: { bottom: 12 } });
    await fireEvent(view.getByTestId('f'), 'layout', {
      nativeEvent: { layout: { height: 71.8 } },
    });
    expect(view.getByTestId('form').props).toMatchObject({
      extraHeight: 72,
      contentInset: { bottom: 12 },
    });
  });

  it('leaves the action last in the scroll outside tabs', async () => {
    const view = await render(
      <KeyboardAwareScrollView
        testID="form"
        footer={<Text>Submit</Text>}
        footerTestID="f"
      >
        <Text>Field</Text>
      </KeyboardAwareScrollView>
    );
    const scroll = view.getByTestId('form');
    const submit = view.getByText('Submit');
    expect(view.root).toBe(scroll);
    expect(scroll).toContainElement(submit);
    expect(view.getByText('Field').parent!.children.at(-1)).toBe(submit);
    expect(view.queryByTestId('f')).toBeNull();
    expect(view.queryByTestId('tab-keyboard-spacer')).toBeNull();
    expect(scroll.props.contentInset).toBeUndefined();
  });
});
