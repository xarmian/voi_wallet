/**
 * Runs the installed library's modal, provider and portal, so when a sheet
 * mounts and unmounts is the library's own timing. Only the inner animated
 * sheet is a stand-in: it draws its children in the library's context, records
 * each close() and lets each case land the library's animation callbacks by
 * hand. Frames are driven by hand too, since
 * present() defers its work to one.
 */

import React, {
  Fragment,
  StrictMode,
  createRef,
  useImperativeHandle,
  useState,
  type ReactNode,
} from 'react';
import { BackHandler, Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import {
  BottomSheetModalProvider,
  type BottomSheetModal,
} from '@gorhom/bottom-sheet';

import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import { closeSheets } from '@/utils/openSheets';
import { HiddenBehindSheet, SheetModal } from '../SheetModal';

type InnerSheetProps = {
  accessible?: boolean;
  index: number;
  onChange: (index: number, position: number, type: number) => void;
  onClose: () => void;
  children: ReactNode;
};

// The mounted inner sheets, oldest first.
const mockSheets: { current: InnerSheetProps }[] = [];
// For each close() the contents called, the props of the render it came from.
const mockCloses: InnerSheetProps[] = [];

jest.mock('@gorhom/bottom-sheet/lib/commonjs/components/bottomSheet', () => {
  const ReactLib = jest.requireActual('react');
  const { BottomSheetProvider } = jest.requireActual(
    '@gorhom/bottom-sheet/lib/commonjs/contexts/external'
  );
  function InnerSheet({
    ref,
    ...props
  }: InnerSheetProps & { ref?: React.Ref<unknown> }) {
    const propsRef = ReactLib.useRef(props);
    ReactLib.useImperativeHandle(ref, () => ({
      snapToIndex: () => {},
      close: () => {},
      forceClose: () => {},
    }));
    ReactLib.useLayoutEffect(() => {
      propsRef.current = props;
    });
    ReactLib.useLayoutEffect(() => {
      mockSheets.push(propsRef);
      return () => {
        mockSheets.splice(mockSheets.indexOf(propsRef), 1);
      };
    }, []);
    // A new close() on every render, as the library's is when a prop changes.
    const close = () => mockCloses.push(props);
    return (
      <BottomSheetProvider value={{ close }}>
        {props.children}
      </BottomSheetProvider>
    );
  }
  return { __esModule: true, default: InnerSheet };
});

// Only the inner sheet uses gestures, and the real module needs its native half.
jest.mock('react-native-gesture-handler', () => ({}));

let frames: (() => void)[] = [];
let realRaf: typeof requestAnimationFrame;

beforeEach(() => {
  frames = [];
  mockCloses.length = 0;
  realRaf = global.requestAnimationFrame;
  global.requestAnimationFrame = ((cb: () => void) => {
    frames.push(cb);
    return frames.length;
  }) as unknown as typeof requestAnimationFrame;
});

afterEach(() => {
  global.requestAnimationFrame = realRaf;
});

type SheetRef = React.RefObject<BottomSheetModal | null>;

const homeRendered = jest.fn();
function Home() {
  homeRendered();
  return <Text testID="home">Home</Text>;
}

function app(sheets: ReactNode) {
  return (
    <BottomSheetModalProvider>
      <HiddenBehindSheet>
        <Home />
        {sheets}
      </HiddenBehindSheet>
    </BottomSheetModalProvider>
  );
}

const present = async (ref: SheetRef) => {
  await act(async () => ref.current!.present());
  await act(async () => {
    frames.splice(0).forEach((frame) => frame());
  });
  const { current: sheet } = mockSheets[mockSheets.length - 1];
  await act(async () => sheet.onChange(sheet.index, 0, 0));
};

const finishClose = (sheet = mockSheets[mockSheets.length - 1]) =>
  act(async () => {
    const { onChange, onClose } = sheet.current;
    onChange(-1, 0, 0);
    onClose();
  });

/** The view around the screen, as each platform's screen reader sees it. */
const behind = () => {
  const { accessibilityElementsHidden, importantForAccessibility } =
    screen.getByTestId('home', { includeHiddenElements: true }).parent!.props;
  return {
    ios: accessibilityElementsHidden,
    android: importantForAccessibility,
  };
};
const HIDDEN = { ios: true, android: 'no-hide-descendants' };
const SHOWN = { ios: false, android: 'auto' };

describe('SheetModal', () => {
  it.each([
    ['by default', {}],
    ['when the caller asks otherwise', { accessible: true }],
  ])('lets a screen reader into the sheet %s', async (_case, props) => {
    const ref = createRef<BottomSheetModal>();
    await render(
      app(
        <SheetModal ref={ref} {...props}>
          <Text>Networks</Text>
        </SheetModal>
      )
    );
    await present(ref);

    expect(mockSheets).toHaveLength(1);
    expect(mockSheets[0].current.accessible).toBe(false);
    expect(screen.getByText('Networks')).toBeTruthy();
  });

  it('counts the sheet even if the caller passes its own container', async () => {
    const ref = createRef<BottomSheetModal>();
    const props = { containerComponent: Fragment };
    await render(
      app(
        <SheetModal ref={ref} {...props}>
          <Text>Networks</Text>
        </SheetModal>
      )
    );
    await present(ref);
    expect(behind()).toEqual(HIDDEN);
  });

  it('hides the screen behind from the opening until the close has finished', async () => {
    const ref = createRef<BottomSheetModal>();
    await render(
      app(
        <SheetModal ref={ref}>
          <Text>Networks</Text>
        </SheetModal>
      )
    );
    expect(behind()).toEqual(SHOWN);

    await present(ref);
    expect(behind()).toEqual(HIDDEN);
    expect(screen.queryByText('Home')).toBeNull();
    // The sheet is drawn outside the hidden view.
    expect(screen.getByText('Networks')).toBeTruthy();

    await act(async () => ref.current!.dismiss());
    expect(behind()).toEqual(HIDDEN);

    await finishClose();
    expect(behind()).toEqual(SHOWN);
    expect(screen.getByText('Home')).toBeTruthy();

    await present(ref);
    expect(behind()).toEqual(HIDDEN);
    await finishClose();
    expect(behind()).toEqual(SHOWN);
  });

  it('keeps the screen hidden until the last of two sheets is gone', async () => {
    const first = createRef<BottomSheetModal>();
    const second = createRef<BottomSheetModal>();
    await render(
      app(
        <>
          <SheetModal ref={first}>
            <Text>First</Text>
          </SheetModal>
          <SheetModal ref={second} stackBehavior="push">
            <Text>Second</Text>
          </SheetModal>
        </>
      )
    );
    await present(first);
    await present(second);
    expect(mockSheets).toHaveLength(2);
    expect(behind()).toEqual(HIDDEN);

    await finishClose(mockSheets[0]);
    expect(mockSheets).toHaveLength(1);
    expect(behind()).toEqual(HIDDEN);

    await finishClose();
    expect(mockSheets).toHaveLength(0);
    expect(behind()).toEqual(SHOWN);
  });

  it('shows the screen again when the owner of an open sheet unmounts', async () => {
    const ref = createRef<BottomSheetModal>();
    const view = await render(
      app(
        <SheetModal ref={ref}>
          <Text>Networks</Text>
        </SheetModal>
      )
    );
    await present(ref);
    expect(behind()).toEqual(HIDDEN);

    await view.rerender(app(null));
    await finishClose(); // the library closes an orphaned sheet, then drops it
    expect(mockSheets).toHaveLength(0);
    expect(behind()).toEqual(SHOWN);
  });

  it('does not leave the next mount hidden when everything unmounts under an open sheet', async () => {
    const ref = createRef<BottomSheetModal>();
    const tree = app(
      <SheetModal ref={ref}>
        <Text>Networks</Text>
      </SheetModal>
    );
    const view = await render(tree);
    await present(ref);
    expect(behind()).toEqual(HIDDEN);

    await view.unmount();
    await render(tree);
    expect(behind()).toEqual(SHOWN);
  });

  it('counts a sheet once under StrictMode', async () => {
    const ref = createRef<BottomSheetModal>();
    await render(
      <StrictMode>
        {app(
          <SheetModal ref={ref}>
            <Text>Networks</Text>
          </SheetModal>
        )}
      </StrictMode>
    );
    await present(ref);
    expect(behind()).toEqual(HIDDEN);

    await finishClose();
    expect(behind()).toEqual(SHOWN);
  });

  it('does not re-render the screen behind when a sheet opens or closes', async () => {
    const ref = createRef<BottomSheetModal>();
    await render(
      app(
        <SheetModal ref={ref}>
          <Text>Networks</Text>
        </SheetModal>
      )
    );
    expect(homeRendered).toHaveBeenCalledTimes(1);
    await present(ref);
    expect(behind()).toEqual(HIDDEN);
    await finishClose();
    expect(behind()).toEqual(SHOWN);
    expect(homeRendered).toHaveBeenCalledTimes(1);
  });
});

describe('a link', () => {
  afterEach(() => resetCoverForTests());

  it.each([
    ['', false],
    [' under the lock cover', true],
  ])('closes the open sheet%s', async (_where, covered) => {
    const ref = createRef<BottomSheetModal>();
    await render(
      app(
        <SheetModal ref={ref}>
          <Text>Networks</Text>
        </SheetModal>
      )
    );
    closeSheets();
    expect(mockCloses).toHaveLength(0);

    await present(ref);
    await act(async () => setCovered(covered));
    closeSheets();
    expect(mockCloses).toHaveLength(1);

    await finishClose();
    closeSheets();
    expect(mockCloses).toHaveLength(1);
  });
});

describe('the Back button', () => {
  type BackListener = Parameters<typeof BackHandler.addEventListener>[1];
  let backListeners: BackListener[];
  const screenBack = jest.fn();
  const exitApp = jest.fn();

  // The real one: newest first, stops at true, and exits if nobody consumes.
  const pressBack = () =>
    act(async () => {
      const event = {} as Parameters<BackListener>[0];
      const consumed = [...backListeners]
        .reverse()
        .some((listener) => listener(event));
      if (!consumed) exitApp();
    });

  beforeEach(() => {
    backListeners = [];
    screenBack.mockReturnValue(true);
    jest
      .spyOn(BackHandler, 'addEventListener')
      .mockImplementation((_event, listener) => {
        backListeners.push(listener);
        return {
          remove: () => {
            backListeners = backListeners.filter((other) => other !== listener);
          },
        };
      });
    BackHandler.addEventListener('hardwareBackPress', screenBack);
  });

  afterEach(() => {
    resetCoverForTests();
    jest.restoreAllMocks();
  });

  const networks = (ref: SheetRef) =>
    app(
      <SheetModal ref={ref}>
        <Text>Networks</Text>
      </SheetModal>
    );

  it('closes the open sheet and goes no further', async () => {
    const ref = createRef<BottomSheetModal>();
    await render(networks(ref));
    await present(ref);

    await pressBack();
    expect(mockCloses).toHaveLength(1);
    expect(screenBack).not.toHaveBeenCalled();
    expect(exitApp).not.toHaveBeenCalled();
  });

  it('is left to the screen before a sheet opens and after it has closed', async () => {
    const ref = createRef<BottomSheetModal>();
    await render(networks(ref));
    await pressBack();
    expect(screenBack).toHaveBeenCalledTimes(1);

    await present(ref);
    await pressBack();
    await finishClose();
    expect(mockSheets).toHaveLength(0);
    expect(screenBack).toHaveBeenCalledTimes(1);

    await pressBack();
    expect(screenBack).toHaveBeenCalledTimes(2);
    expect(mockCloses).toHaveLength(1);
  });

  it('is consumed while the sheet is still closing', async () => {
    const ref = createRef<BottomSheetModal>();
    await render(networks(ref));
    await present(ref);
    await pressBack();

    await pressBack();
    expect(screenBack).not.toHaveBeenCalled();
    expect(exitApp).not.toHaveBeenCalled();
  });

  it('closes the top sheet first, even after the lower one re-renders', async () => {
    const first = createRef<BottomSheetModal>();
    const second = createRef<BottomSheetModal>();
    const renderFirst = createRef<() => void>();
    function First() {
      const [count, setCount] = useState(0);
      useImperativeHandle(renderFirst, () => () => setCount((n) => n + 1), []);
      return (
        <SheetModal ref={first} onChange={() => {}}>
          <Text>First {count}</Text>
        </SheetModal>
      );
    }
    await render(
      app(
        <>
          <First />
          <SheetModal ref={second} stackBehavior="push">
            <Text>Second</Text>
          </SheetModal>
        </>
      )
    );
    await present(first);
    await present(second);
    const [lower, top] = mockSheets;

    await pressBack();
    expect(mockCloses).toHaveLength(1);
    expect(mockCloses[0]).toBe(top.current);

    // Only the lower one: the top one keeps its props.
    const [lowerBefore, topBefore] = [lower.current, top.current];
    await act(async () => renderFirst.current!());
    expect(lower.current).not.toBe(lowerBefore);
    expect(top.current).toBe(topBefore);
    await pressBack();
    expect(mockCloses).toHaveLength(2);
    expect(mockCloses[1]).toBe(top.current);

    await finishClose(top);
    expect(mockSheets).toEqual([lower]);
    await pressBack();
    expect(mockCloses).toHaveLength(3);
    // The current close(), not the one from before the re-render.
    expect(mockCloses[2]).toBe(lower.current);
    expect(screenBack).not.toHaveBeenCalled();
  });

  it('does nothing under the lock cover', async () => {
    const ref = createRef<BottomSheetModal>();
    await render(networks(ref));
    await present(ref);

    await act(async () => setCovered(true));
    await pressBack();
    expect(mockCloses).toHaveLength(0);
    expect(screenBack).not.toHaveBeenCalled();
    expect(exitApp).not.toHaveBeenCalled();

    await act(async () => setCovered(false));
    await pressBack();
    expect(mockCloses).toHaveLength(1);
  });

  it('is released when everything unmounts under an open sheet', async () => {
    const ref = createRef<BottomSheetModal>();
    const view = await render(networks(ref));
    await present(ref);
    expect(backListeners).toHaveLength(2);

    await view.unmount();
    expect(backListeners).toEqual([screenBack]);
  });

  it('closes the sheet once under StrictMode', async () => {
    const ref = createRef<BottomSheetModal>();
    const view = await render(<StrictMode>{networks(ref)}</StrictMode>);
    await present(ref);

    await pressBack();
    expect(mockCloses).toHaveLength(1);
    expect(screenBack).not.toHaveBeenCalled();

    await view.unmount();
    expect(backListeners).toEqual([screenBack]);
  });
});
