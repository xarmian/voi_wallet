/**
 * useBottomSheetModalVisibility tests (TASK-432).
 *
 * These run the REAL installed @gorhom/bottom-sheet BottomSheetModal (its
 * compiled lib, same status machine as the src Metro bundles), so the
 * DISMISSING latch from gorhom/react-native-bottom-sheet#2669 is the library's
 * own. Mocked: the inner animated BottomSheet (a controllable stand-in), the
 * portal host, the provider context and the logger. Frames and animation
 * callbacks are driven by hand so each case can land a visibility change in
 * the exact gap a real device can hit:
 *   - requestAnimationFrame: present() defers its work to a frame;
 *   - startOpen(): the inner sheet starts animating (modal onAnimate);
 *   - settle(): the open animation lands (modal onChange(index));
 *   - finishClose(): a close animation lands (onChange(-1), then onClose);
 *   - finishSilentClose(): a close lands after an interrupted open. The
 *     library's index never left -1, so only onClose fires.
 *
 * The Host is the app's parent: the hook's onClose sets isVisible=false.
 */

import React, {
  forwardRef,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { act, render } from '@testing-library/react-native';
import type { BottomSheetModal as BottomSheetModalType } from '@gorhom/bottom-sheet';

import { useBottomSheetModalVisibility } from '../useBottomSheetModalVisibility';

type SheetProps = {
  index: number;
  onAnimate: (from: number, to: number, fromPos: number, toPos: number) => void;
  onChange: (index: number, position: number, type: number) => void;
  onClose: () => void;
};

// The mounted inner sheet, if any. Reset per test.
const mockSheet: {
  props: SheetProps | null;
  forced: boolean;
  snaps: number;
  forceCloses: number;
  /** forceClose() returns without closing, as the real sheet does when it
   * has not yet moved off its closed position. */
  noopClose: boolean;
} = { props: null, forced: false, snaps: 0, forceCloses: 0, noopClose: false };

jest.mock('@gorhom/bottom-sheet/lib/commonjs/components/bottomSheet', () => {
  const ReactLib = jest.requireActual('react');
  const Sheet = ReactLib.forwardRef(
    (props: SheetProps, ref: React.Ref<unknown>) => {
      mockSheet.props = props;
      ReactLib.useImperativeHandle(ref, () => ({
        snapToIndex: () => {
          // BottomSheet refuses a snap while a forced close is running.
          if (!mockSheet.forced) mockSheet.snaps += 1;
        },
        forceClose: () => {
          mockSheet.forceCloses += 1;
          if (!mockSheet.noopClose) mockSheet.forced = true;
        },
        close: () => {},
      }));
      ReactLib.useEffect(
        () => () => {
          mockSheet.props = null;
          mockSheet.forced = false;
        },
        []
      );
      return null;
    }
  );
  return { __esModule: true, default: Sheet };
});

jest.mock('@gorhom/bottom-sheet/lib/commonjs/hooks', () => ({
  useBottomSheetModalInternal: () => ({
    hostName: undefined,
    containerLayoutState: undefined,
    mountSheet: () => {},
    unmountSheet: () => {},
    willUnmountSheet: () => {},
  }),
}));

jest.mock('@gorhom/bottom-sheet/lib/commonjs/utilities', () => ({
  print: () => {},
}));

// The modal gates its content through the portal's mount/update callbacks
// (handlePortalRender refuses while DISMISSING). Render children only once a
// callback has let them through, as the real host would.
jest.mock('@gorhom/portal', () => {
  const ReactLib = jest.requireActual('react');
  function Portal({
    children,
    handleOnMount,
    handleOnUpdate,
    handleOnUnmount,
  }: {
    children: React.ReactNode;
    handleOnMount: (render: () => void) => void;
    handleOnUpdate: (render: () => void) => void;
    handleOnUnmount: (unmount: () => void) => void;
  }) {
    const [shown, setShown] = ReactLib.useState(false);
    const mounted = ReactLib.useRef(false);
    ReactLib.useEffect(() => {
      if (!mounted.current) {
        mounted.current = true;
        handleOnMount(() => setShown(true));
      } else {
        handleOnUpdate(() => setShown(true));
      }
    });
    ReactLib.useEffect(() => () => handleOnUnmount(() => {}), []);
    return shown ? children : null;
  }
  return { Portal, usePortal: () => ({ removePortal: () => {} }) };
});

const { default: BottomSheetModal } = jest.requireActual(
  '@gorhom/bottom-sheet/lib/commonjs/components/bottomSheetModal/BottomSheetModal'
) as { default: React.ComponentType<Record<string, unknown>> };

let frames: (() => void)[] = [];
let realRaf: typeof requestAnimationFrame;

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['requestAnimationFrame'] });
  mockSheet.props = null;
  mockSheet.forced = false;
  mockSheet.snaps = 0;
  mockSheet.forceCloses = 0;
  mockSheet.noopClose = false;
  frames = [];
  realRaf = global.requestAnimationFrame;
  global.requestAnimationFrame = ((cb: () => void) => {
    frames.push(cb);
    return frames.length;
  }) as unknown as typeof requestAnimationFrame;
});

afterEach(() => {
  global.requestAnimationFrame = realRaf;
  jest.useRealTimers();
});

type Controls = { setVisible: (v: boolean) => void; visible: () => boolean };

type HostProps = {
  guarded: boolean;
  /** False for a parent that ignores the close. */
  mirror: boolean;
  onClose: () => void;
};

const Host = forwardRef<Controls, HostProps>(function Host(
  { guarded, mirror, onClose },
  ref
) {
  const [visible, setVisible] = useState(false);
  useImperativeHandle(ref, () => ({ setVisible, visible: () => visible }));
  const sheetRef = useRef<BottomSheetModalType>(null);
  const sync = useBottomSheetModalVisibility(
    sheetRef,
    guarded && visible,
    () => {
      onClose();
      if (mirror) setVisible(false);
    }
  );
  // The pre-TASK-432 wrapper, for the negative control.
  React.useEffect(() => {
    if (guarded) return;
    if (visible) sheetRef.current?.present();
    else sheetRef.current?.dismiss();
  }, [guarded, visible]);
  return (
    <BottomSheetModal
      ref={sheetRef}
      snapPoints={['85%']}
      onDismiss={guarded ? sync.onDismiss : undefined}
      onChange={guarded ? sync.onChange : undefined}
    />
  );
});

async function setup(guarded = true, mirror = true) {
  const ref = React.createRef<Controls>();
  const host = (onClose: () => void) => (
    <Host ref={ref} guarded={guarded} mirror={mirror} onClose={onClose} />
  );
  const onClose = jest.fn();
  const view = await render(host(onClose));
  return {
    onClose,
    replaceOnClose: (next: () => void) => view.rerender(host(next)),
    unmount: () => view.unmount(),
    wait: (ms: number) =>
      act(async () => {
        jest.advanceTimersByTime(ms);
      }),
    show: (v: boolean) => act(async () => ref.current!.setVisible(v)),
    visible: () => ref.current!.visible(),
    frame: () =>
      act(async () => {
        frames.splice(0).forEach((f) => f());
      }),
    startOpen: () =>
      act(async () => {
        const p = mockSheet.props!;
        p.onAnimate(-1, p.index, 0, 0);
      }),
    settle: () =>
      act(async () => {
        mockSheet.props!.onChange(mockSheet.props!.index, 0, 0);
      }),
    finishClose: () =>
      act(async () => {
        const p = mockSheet.props!;
        p.onChange(-1, 0, 0);
        p.onClose();
      }),
    finishSilentClose: () =>
      act(async () => {
        mockSheet.props!.onClose();
      }),
    /** Open fully: present frame, open animation starts and lands. */
    async open() {
      await this.show(true);
      await this.frame();
      expect(mockSheet.props).not.toBeNull();
      await this.startOpen();
      await this.settle();
    },
    /** The open animation is stopped on its last position: no onChange. */
    async interruptedOpen() {
      await this.show(true);
      await this.frame();
      await this.startOpen();
    },
  };
}

describe('useBottomSheetModalVisibility (real BottomSheetModal 5.2.14)', () => {
  it('negative control: the unguarded effect never opens a sheet mounted hidden', async () => {
    const s = await setup(false);
    await s.show(true);
    await s.frame();
    expect(mockSheet.props).toBeNull();
  });

  it('opens a sheet that mounted hidden', async () => {
    const s = await setup();
    await s.show(true);
    await s.frame();
    expect(mockSheet.props).not.toBeNull();
  });

  it('reopens after a close-button close (forced dismiss runs to completion)', async () => {
    const s = await setup();
    await s.open();
    await s.show(false);
    expect(mockSheet.forced).toBe(true);
    await s.finishClose();
    expect(mockSheet.props).toBeNull();

    await s.open();
  });

  it('reopens after a pan-down/backdrop close the library performs itself', async () => {
    const s = await setup();
    await s.open();
    // No dismiss(): the sheet animates closed on its own.
    await s.finishClose();
    expect(s.visible()).toBe(false);
    expect(mockSheet.props).toBeNull();

    await s.open();
  });

  it('a hide before the present frame (Codex #1) does not wedge the sheet', async () => {
    const s = await setup();
    await s.show(true);
    await s.show(false); // e.g. Android Back right after the tap
    await s.frame();
    // The held hide waits for the open to settle, not merely start: a
    // forceClose() before the sheet moves is a no-op in the library.
    await s.startOpen();
    expect(mockSheet.forceCloses).toBe(0);
    await s.settle();
    expect(mockSheet.forced).toBe(true);
    await s.finishClose();
    expect(mockSheet.props).toBeNull();

    await s.open();
  });

  it('a reopen during a forced close is held, not dropped into the close (Codex #2)', async () => {
    const s = await setup();
    await s.open();
    await s.show(false);
    await s.show(true);
    await s.frame();
    expect(mockSheet.snaps).toBe(0); // nothing fired into the closing sheet
    await s.finishClose();
    // The wrapper mirrors the old close into isVisible=false; the sheet must
    // end closed and still be openable.
    expect(s.visible()).toBe(false);
    await s.frame();
    expect(mockSheet.props).toBeNull();

    await s.open();
  });

  it('a close landing before a held reopen never leaves the sheet open while hidden (Codex #3)', async () => {
    const s = await setup();
    await s.open();
    await s.show(false);
    await s.show(true);
    await s.finishClose(); // onChange(-1) mirrors false; onDismiss fires
    await s.frame();
    // No present() slips out after the close: nothing mounts while hidden.
    expect(s.visible()).toBe(false);
    expect(mockSheet.props).toBeNull();

    await s.open();
  });

  it('a close that turns out to be a no-op is retried when the sheet settles open', async () => {
    const s = await setup();
    await s.open();
    mockSheet.noopClose = true;
    await s.show(false);
    expect(mockSheet.forceCloses).toBe(1);
    // The sheet never closed; it reports itself settled open again.
    mockSheet.noopClose = false;
    await s.settle();
    expect(mockSheet.forceCloses).toBe(2);
    await s.finishClose();
    expect(mockSheet.props).toBeNull();

    await s.open();
  });

  it('a show held through a close is applied once the close lands, if the parent still wants it', async () => {
    const s = await setup(true, false); // parent ignores onChange(-1)
    await s.open();
    await s.show(false);
    await s.show(true);
    await s.finishClose();
    expect(s.visible()).toBe(true);
    await s.frame();
    expect(mockSheet.props).not.toBeNull();
  });

  it('tells the parent exactly once about a normal close', async () => {
    const s = await setup();
    await s.open();
    await s.finishClose();
    expect(s.onClose).toHaveBeenCalledTimes(1);

    await s.open();
    await s.finishClose();
    expect(s.onClose).toHaveBeenCalledTimes(2);
  });

  it('a close the library performs after an interrupted open stays closed', async () => {
    const s = await setup();
    await s.interruptedOpen();
    await s.finishSilentClose();
    expect(s.onClose).toHaveBeenCalledTimes(1);
    expect(s.visible()).toBe(false);
    await s.frame();
    expect(mockSheet.props).toBeNull();

    await s.open();
  });

  it('a hide after an interrupted open closes the sheet once the wait is over', async () => {
    const s = await setup();
    await s.interruptedOpen();
    await s.show(false);
    await s.wait(499);
    expect(mockSheet.forceCloses).toBe(0);
    await s.wait(1);
    expect(mockSheet.forceCloses).toBe(1);
    await s.finishSilentClose();
    await s.frame();
    expect(mockSheet.props).toBeNull();

    await s.open();
  });

  it('a held hide is applied when the sheet settles, and not again after the wait', async () => {
    const s = await setup();
    await s.interruptedOpen();
    await s.show(false);
    await s.wait(300);
    await s.settle();
    expect(mockSheet.forceCloses).toBe(1);
    await s.wait(1000);
    expect(mockSheet.forceCloses).toBe(1);
  });

  it('a show during the wait cancels the held hide', async () => {
    const s = await setup();
    await s.interruptedOpen();
    await s.show(false);
    await s.wait(300);
    await s.show(true);
    await s.wait(1000);
    expect(mockSheet.forceCloses).toBe(0);
    expect(mockSheet.props).not.toBeNull();
  });

  it('an unmount during the wait cancels the held hide', async () => {
    const s = await setup();
    await s.interruptedOpen();
    const setTimer = jest.spyOn(global, 'setTimeout');
    const clearTimer = jest.spyOn(global, 'clearTimeout');
    await s.show(false);
    const waits = setTimer.mock.calls.flatMap(([, ms], i) =>
      ms === 500 ? [setTimer.mock.results[i].value] : []
    );
    expect(waits).toHaveLength(1);
    await s.wait(300);
    await s.unmount();
    // Read from the timers: after an unmount the ref is empty, so a late
    // dismiss() would not show in forceCloses.
    expect(clearTimer).toHaveBeenCalledWith(waits[0]);
    s.onClose.mockClear();
    await s.wait(1000);
    expect(mockSheet.forceCloses).toBe(0);
    expect(s.onClose).not.toHaveBeenCalled();
    setTimer.mockRestore();
    clearTimer.mockRestore();
  });

  it('a changed onClose does not restart the wait, and is the one that is told', async () => {
    const s = await setup();
    await s.interruptedOpen();
    await s.show(false);
    await s.wait(300);
    const next = jest.fn();
    await s.replaceOnClose(next);
    await s.wait(200);
    expect(mockSheet.forceCloses).toBe(1);
    await s.finishSilentClose();
    expect(s.onClose).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });
});
