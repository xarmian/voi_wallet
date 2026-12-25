import React from 'react';
import { UR, UREncoder } from '@ngraveio/bc-ur';
import { encode } from 'cbor-sync';
import { act, fireEvent, render } from '@testing-library/react-native';
import { resetCoverForTests } from '@/utils/lockCover';
import { REMOTE_SIGNER_CONSTANTS } from '@/types/remoteSigner';
import { AnimatedQRService } from '@/services/remoteSigner/animatedQR';
import { AnimatedQRScanner } from '../AnimatedQRScanner';

let mockCameraRenders = 0;
jest.mock('expo-camera', () => ({
  CameraView: (props: object) => {
    mockCameraRenders += 1;
    return require('react').createElement(require('react-native').View, {
      ...props,
      testID: 'camera',
    });
  },
  useCameraPermissions: () => [{ granted: true }, jest.fn()],
}));
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (callback: () => void) => {
    require('react').useEffect(callback, [callback]);
  },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

// Text that does not repeat, so every part of the code is different.
const payload = JSON.stringify(
  Array.from({ length: 400 }, (_, i) => `entry-${i * 7919}`)
);
const { frames } = AnimatedQRService.encode(payload);
// The first `total` frames carry one part each; the rest are redundancy.
const total = AnimatedQRService.getSequenceInfo(frames[0])!.total;

let now = 0;
beforeEach(() => {
  now = 1_000_000;
  mockCameraRenders = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => {
  resetCoverForTests();
  jest.restoreAllMocks();
});

type View = Awaited<ReturnType<typeof render>>;
const scan = async (view: View, data: string) => {
  now += 200;
  await act(async () =>
    view.getByTestId('camera').props.onBarcodeScanned({ data })
  );
};
const progressText = (received: number) =>
  `${Math.round((received / total) * 100)}% • ${received} frames`;

it('uses a payload that needs several frames', () => {
  expect(payload.length).toBeGreaterThan(
    REMOTE_SIGNER_CONSTANTS.SINGLE_QR_MAX_BYTES
  );
  expect(total).toBeGreaterThanOrEqual(4);
  expect(frames.length).toBeGreaterThan(total);
});

it('does not render the camera again while the frames of a payload arrive', async () => {
  const onScan = jest.fn();
  const onProgress = jest.fn();
  const view = await render(
    <AnimatedQRScanner onScan={onScan} onProgress={onProgress} />
  );
  const rendersBefore = mockCameraRenders;
  expect(rendersBefore).toBeGreaterThan(0);

  for (const frame of frames) await scan(view, frame);

  expect(onProgress).toHaveBeenCalledTimes(total);
  expect(onScan).toHaveBeenCalledTimes(1);
  expect(onScan).toHaveBeenCalledWith(payload);
  expect(mockCameraRenders).toBe(rendersBefore);
});

it('stops committing when the parts only repeat', async () => {
  const onCommit = jest.fn();
  const onProgress = jest.fn();
  const view = await render(
    <React.Profiler id="scanner" onRender={onCommit}>
      <AnimatedQRScanner onScan={jest.fn()} onProgress={onProgress} />
    </React.Profiler>
  );
  await scan(view, frames[0]);
  onCommit.mockClear();
  await scan(view, frames[1]);
  expect(onCommit).toHaveBeenCalled();
  // React may still run the component once for the first update without a change.
  await scan(view, frames[0]);
  onCommit.mockClear();

  for (const frame of [frames[1], frames[0], frames[1]])
    await scan(view, frame);

  expect(onProgress).toHaveBeenCalledTimes(6);
  expect(onProgress.mock.calls[5][0]).toEqual(onProgress.mock.calls[1][0]);
  expect(onCommit).not.toHaveBeenCalled();
});

it('shows the percentage and the frame count as the parts arrive', async () => {
  const view = await render(<AnimatedQRScanner onScan={jest.fn()} />);
  expect(view.queryByText(/frames$/)).toBeNull();

  for (let received = 1; received <= total; received++) {
    await scan(view, frames[received - 1]);
    expect(view.getByText(progressText(received))).toBeTruthy();
  }
});

it('processes the same frame twice in a row once', async () => {
  const onProgress = jest.fn();
  const view = await render(
    <AnimatedQRScanner onScan={jest.fn()} onProgress={onProgress} />
  );
  await scan(view, frames[0]);
  await scan(view, frames[0]);
  expect(onProgress).toHaveBeenCalledTimes(1);
});

it('starts over after a reset and accepts the last frame again', async () => {
  const onProgress = jest.fn();
  const view = await render(
    <AnimatedQRScanner onScan={jest.fn()} onProgress={onProgress} />
  );
  await scan(view, frames[0]);
  await scan(view, frames[1]);
  expect(view.getByText(progressText(2))).toBeTruthy();

  await fireEvent.press(view.getByText('Reset Scanner'));
  expect(view.queryByText(/frames$/)).toBeNull();
  expect(view.queryByText('Receiving animated QR...')).toBeNull();

  await scan(view, frames[1]);
  expect(onProgress).toHaveBeenCalledTimes(3);
  expect(view.getByText(progressText(1))).toBeTruthy();
});

it('gives the payload to an onScan that was passed during the scan', async () => {
  const first = jest.fn();
  const second = jest.fn();
  const view = await render(<AnimatedQRScanner onScan={first} />);
  await scan(view, frames[0]);
  await view.rerender(<AnimatedQRScanner onScan={second} />);
  for (const frame of frames.slice(1, total)) await scan(view, frame);

  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledWith(payload);
});

describe('when onScan does not accept the code', () => {
  it('ignores the same animated code and reads the next one', async () => {
    const wrong = AnimatedQRService.encode(`wrong ${payload}`).frames;
    const onScan = jest.fn((data: string) =>
      data === payload ? undefined : (false as const)
    );
    const onProgress = jest.fn();
    const view = await render(
      <AnimatedQRScanner onScan={onScan} onProgress={onProgress} />
    );
    for (const frame of wrong) await scan(view, frame);
    expect(onScan).toHaveBeenCalledTimes(1);
    expect(view.queryByText('Receiving animated QR...')).toBeNull();

    onProgress.mockClear();
    for (let i = 0; i < 3; i++)
      for (const frame of wrong) await scan(view, frame);
    expect(onScan).toHaveBeenCalledTimes(1);
    expect(onProgress).not.toHaveBeenCalled();
    expect(view.queryByText('Receiving animated QR...')).toBeNull();

    for (const frame of frames) await scan(view, frame);
    expect(onScan).toHaveBeenCalledTimes(2);
    expect(onScan).toHaveBeenLastCalledWith(payload);
  });

  it('refuses an animated code that holds no text, and reads the next one', async () => {
    // Another hardware wallet's export is a map, not bytes.
    const map = Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [`key-${i}`, i * 7919])
    );
    const encoder = new UREncoder(new UR(encode(map)), 200, 0, 10);
    const onScan = jest.fn((data: string) =>
      data === payload ? undefined : (false as const)
    );
    const view = await render(<AnimatedQRScanner onScan={onScan} />);
    for (let i = 0; i < encoder.fragmentsLength; i++)
      await scan(view, encoder.nextPart());
    expect(onScan).toHaveBeenCalledTimes(1);

    for (const frame of frames) await scan(view, frame);
    expect(onScan).toHaveBeenCalledTimes(2);
    expect(onScan).toHaveBeenLastCalledWith(payload);
  });

  it('ignores the same static code and reads the next one', async () => {
    const onScan = jest.fn((data: string) =>
      data === 'right' ? undefined : (false as const)
    );
    const view = await render(<AnimatedQRScanner onScan={onScan} />);
    for (let i = 0; i < 3; i++) await scan(view, 'wrong');
    expect(onScan).toHaveBeenCalledTimes(1);
    await scan(view, 'right');
    expect(onScan).toHaveBeenCalledTimes(2);
  });

  it('still stops after an accepted code', async () => {
    const onScan = jest.fn();
    const view = await render(<AnimatedQRScanner onScan={onScan} />);
    await scan(view, 'first');
    await scan(view, 'second');
    expect(onScan).toHaveBeenCalledTimes(1);
  });
});
