/**
 * Runs the installed library's modal, provider and portal, so when a sheet
 * mounts and unmounts is the library's own timing. Only the inner animated
 * sheet is a stand-in: it draws its children and lets each case land the
 * library's animation callbacks by hand. Frames are driven by hand too, since
 * present() defers its work to one.
 */

import React, { Fragment, StrictMode, createRef, type ReactNode } from 'react';
import { Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import {
  BottomSheetModalProvider,
  type BottomSheetModal,
} from '@gorhom/bottom-sheet';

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

jest.mock('@gorhom/bottom-sheet/lib/commonjs/components/bottomSheet', () => {
  const ReactLib = jest.requireActual('react');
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
    return props.children;
  }
  return { __esModule: true, default: InnerSheet };
});

// Only the inner sheet uses gestures, and the real module needs its native half.
jest.mock('react-native-gesture-handler', () => ({}));

let frames: (() => void)[] = [];
let realRaf: typeof requestAnimationFrame;

beforeEach(() => {
  frames = [];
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
