/** What the scanner does with an answer that comes later than the scan. */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import { AnimatedQRService } from '@/services/remoteSigner/animatedQR';
import { AnimatedQRScanner } from '../AnimatedQRScanner';

jest.mock('expo-camera', () => ({
  CameraView: (props: object) =>
    require('react').createElement(require('react-native').View, {
      ...props,
      testID: 'camera',
    }),
  useCameraPermissions: () => [{ granted: true }, jest.fn()],
}));
let mockFocusEffect: () => void;
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (callback: () => void) => {
    mockFocusEffect = callback;
    require('react').useEffect(callback, [callback]);
  },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

const long = (name: string) =>
  JSON.stringify(Array.from({ length: 400 }, (_, i) => `${name}-${i * 7919}`));
const animated = (name: string) => AnimatedQRService.encode(long(name)).frames;
const singlePart = (text: string) => AnimatedQRService.encode(text).frames;
const UNDECODABLE = 'ur:bytes/zz';
const RECEIVING = 'Receiving animated QR...';

type Answer = void | false;
/** A callback that answers each call only when the test says so. */
function slowAnswers() {
  const pending: ((answer: Answer) => void)[] = [];
  const callback = jest.fn(
    (_text: string) => new Promise<Answer>((resolve) => pending.push(resolve))
  );
  const answer = (call: number, value: Answer) =>
    act(async () => pending[call](value));
  return { callback, answer };
}

let now = 0;
beforeEach(() => {
  now = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  resetCoverForTests();
  jest.restoreAllMocks();
});

type View = Awaited<ReturnType<typeof render>>;
const scan = async (view: View, ...codes: string[]) => {
  for (const data of codes) {
    now += 200;
    await act(async () =>
      view.getByTestId('camera').props.onBarcodeScanned({ data })
    );
  }
};

describe.each([
  ['a static', ['wrong'], ['right'], 'right'],
  ['a single-part', singlePart('wrong'), singlePart('right'), 'right'],
  ['an animated', animated('wrong'), animated('right'), long('right')],
])('%s code that is answered later', (_kind, wrong, right, rightText) => {
  it('reads nothing until the answer, then ignores the refused code and reads the next one', async () => {
    const { callback, answer } = slowAnswers();
    const view = await render(<AnimatedQRScanner onScan={callback} />);
    await scan(view, ...wrong);
    expect(callback).toHaveBeenCalledTimes(1);

    await scan(view, ...right, ...wrong);
    expect(callback).toHaveBeenCalledTimes(1);

    await answer(0, false);
    expect(view.queryByText(RECEIVING)).toBeNull();
    await scan(view, ...wrong, ...wrong);
    expect(callback).toHaveBeenCalledTimes(1);

    await scan(view, ...right);
    expect(callback).toHaveBeenCalledTimes(2);
    expect(callback).toHaveBeenLastCalledWith(rightText);
  });

  it('stays stopped when the code was accepted', async () => {
    const { callback, answer } = slowAnswers();
    const view = await render(<AnimatedQRScanner onScan={callback} />);
    await scan(view, ...right);
    await answer(0, undefined);
    await scan(view, ...wrong);
    expect(callback).toHaveBeenCalledTimes(1);
  });
});

it('reads on in the same tick after an immediate refusal', async () => {
  const onScan = jest.fn((): false => false);
  const view = await render(<AnimatedQRScanner onScan={onScan} />);
  const { onBarcodeScanned } = view.getByTestId('camera').props;
  await act(async () => {
    for (const data of ['wrong', 'next']) {
      now += 200;
      onBarcodeScanned({ data });
    }
  });
  expect(onScan).toHaveBeenCalledTimes(2);
});

describe('a code that cannot be decoded', () => {
  it.each([
    ['refused', false],
    ['settled without an answer', undefined],
  ] as const)(
    'waits while the error is open, then reads on once it is %s',
    async (_name, value) => {
      const { callback: onError, answer } = slowAnswers();
      const onScan = jest.fn();
      const view = await render(
        <AnimatedQRScanner onScan={onScan} onError={onError} />
      );
      await scan(view, UNDECODABLE);
      expect(onError).toHaveBeenCalledTimes(1);
      await scan(view, 'right', UNDECODABLE);
      expect(onScan).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledTimes(1);

      await answer(0, value);
      await scan(view, UNDECODABLE);
      expect(onError).toHaveBeenCalledTimes(1);
      await scan(view, 'right');
      expect(onScan).toHaveBeenCalledTimes(1);
    }
  );

  it('does not stop a scanner whose onError gives no answer', async () => {
    const onScan = jest.fn();
    const view = await render(
      <AnimatedQRScanner onScan={onScan} onError={jest.fn()} />
    );
    await scan(view, UNDECODABLE, 'right');
    expect(onScan).toHaveBeenCalledTimes(1);
  });

  it('reads the next animated code after a failed one was refused', async () => {
    const failed = animated('failed');
    const { processFrame } = AnimatedQRService;
    jest
      .spyOn(AnimatedQRService, 'processFrame')
      .mockImplementation((decoder, frame) =>
        failed.includes(frame)
          ? {
              isComplete: true,
              isSuccess: false,
              progress: 100,
              receivedCount: 1,
              expectedCount: 1,
              error: 'Decoding failed',
            }
          : processFrame.call(AnimatedQRService, decoder, frame)
      );
    const { callback: onError, answer } = slowAnswers();
    const onScan = jest.fn();
    const view = await render(
      <AnimatedQRScanner onScan={onScan} onError={onError} />
    );
    await scan(view, ...failed);
    expect(onError).toHaveBeenCalledTimes(1);
    await answer(0, false);
    await scan(view, ...failed);
    expect(onError).toHaveBeenCalledTimes(1);
    await scan(view, ...animated('right'));
    expect(onScan).toHaveBeenCalledWith(long('right'));
  });
});

describe('an answer that comes after the scanner started over', () => {
  const [first] = animated('second');
  const startOver: [string, (view: View) => Promise<void>][] = [
    [
      'with Reset Scanner',
      async (view) => {
        await fireEvent.press(view.getByText('Reset Scanner'));
      },
    ],
    ['on focus', () => act(async () => mockFocusEffect())],
    [
      'after the lock cover',
      async () => {
        await act(async () => setCovered(true));
        await act(async () => setCovered(false));
      },
    ],
  ];

  it.each(startOver)(
    'leaves a scan alone that began since, %s',
    async (_name, reset) => {
      const { callback, answer } = slowAnswers();
      const view = await render(<AnimatedQRScanner onScan={callback} />);
      await scan(view, ...animated('first'));
      await reset(view);
      await scan(view, first);
      expect(view.getByText(/ 1 frames$/)).toBeTruthy();

      await answer(0, false);
      expect(view.getByText(/ 1 frames$/)).toBeTruthy();
      // The answer was about the first code, not the one being read now.
      await scan(view, ...animated('second').slice(1));
      expect(callback).toHaveBeenLastCalledWith(long('second'));
    }
  );

  it.each(startOver)(
    'does not reopen a scan that was completed since, %s',
    async (_name, reset) => {
      const { callback, answer } = slowAnswers();
      const view = await render(<AnimatedQRScanner onScan={callback} />);
      await scan(view, ...animated('first'));
      await reset(view);
      await scan(view, 'second');
      expect(callback).toHaveBeenCalledTimes(2);
      await answer(1, undefined);

      await answer(0, false);
      await scan(view, 'third');
      expect(callback).toHaveBeenCalledTimes(2);
    }
  );

  it('does nothing once the scanner is gone', async () => {
    const createDecoder = jest.spyOn(AnimatedQRService, 'createDecoder');
    const { callback, answer } = slowAnswers();
    const view = await render(<AnimatedQRScanner onScan={callback} />);
    await scan(view, ...animated('first'));
    await view.unmount();
    createDecoder.mockClear();
    await answer(0, false);
    expect(createDecoder).not.toHaveBeenCalled();
  });
});
