/**
 * The connection modal's own connect ends when the modal is hidden or
 * unmounted, and a connect ended that way shows no failure.
 */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('../DeviceDiscovery', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/debug/DebugLogsModal', () => ({
  DebugLogsModal: () => null,
}));
jest.mock('@/services/debug/logger', () => ({
  debugLogger: { addDebugEntry: jest.fn() },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    getDevices: jest.fn(),
    getConnectedDevice: jest.fn(),
    on: jest.fn(() => () => {}),
    connect: jest.fn(),
    disconnect: jest.fn(),
  },
}));

import { ledgerTransportService } from '@/services/ledger/transport';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import LedgerConnectionModal from '../ConnectionModal';

const service = ledgerTransportService as unknown as Record<string, jest.Mock>;

const DEVICE = {
  id: 'ble-ledger-1',
  name: 'Nano X',
  type: 'ble',
  connected: false,
};

const flush = async () => {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
};

/** A connect() that settles only when the test rejects it. */
const pendingConnect = () => {
  const handle: {
    signal: AbortSignal | undefined;
    reject: (error: Error) => void;
  } = { signal: undefined, reject: () => {} };
  service.connect.mockImplementationOnce(
    (_id: string, options: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        handle.signal = options.signal;
        handle.reject = reject;
      })
  );
  return handle;
};

const modal = (visible: boolean, inline?: boolean) => (
  <LedgerConnectionModal
    visible={visible}
    inline={inline}
    onClose={() => {}}
    initialDeviceId={DEVICE.id}
  />
);

/** Open the modal on the device and start its connect. */
async function connecting(inline?: boolean) {
  const connect = pendingConnect();
  const view = await render(modal(true, inline));
  await flush();
  // Not awaited: the press resolves only when the connect settles.
  void fireEvent.press(view.getByText('Connect'));
  await flush();
  expect(service.connect).toHaveBeenCalledTimes(1);
  expect(connect.signal).toBeDefined();
  expect(connect.signal!.aborted).toBe(false);
  return { view, connect };
}

beforeEach(() => {
  service.connect.mockReset();
  service.getDevices.mockReturnValue([DEVICE]);
  service.getConnectedDevice.mockReturnValue(null);
});

describe('LedgerConnectionModal connect abort', () => {
  it('hiding the modal aborts its connect', async () => {
    const { view, connect } = await connecting();

    await view.rerender(modal(false));
    await flush();

    expect(connect.signal!.aborted).toBe(true);
    await view.unmount();
  });

  it('unmounting while connecting aborts the connect', async () => {
    const { view, connect } = await connecting();

    await view.unmount();

    expect(connect.signal!.aborted).toBe(true);
  });

  it('a connect cancelled by hiding shows no failure when reopened', async () => {
    const { view, connect } = await connecting();

    await view.rerender(modal(false));
    await flush();
    await act(async () => {
      connect.reject(new Error('Connection cancelled'));
      await flush();
    });
    await view.rerender(modal(true));
    await flush();

    expect(view.queryByText('Connection cancelled')).toBeNull();
    expect(view.getByText('Connect')).toBeTruthy();
    await view.unmount();
  });

  it('a lock hides the modal without aborting its connect', async () => {
    resetCoverForTests();
    const { view, connect } = await connecting();

    await act(async () => setCovered(true));
    expect(view.queryByText('Close')).toBeNull();
    await act(async () => setCovered(false));

    expect(view.getByText('Close')).toBeTruthy();
    expect(connect.signal!.aborted).toBe(false);
    expect(service.connect).toHaveBeenCalledTimes(1);
    await view.unmount();
    resetCoverForTests();
  });

  it('draws inline without a native Modal, and hiding it aborts its connect', async () => {
    const { view, connect } = await connecting(true);
    expect(
      view.container.queryAll((node) => node.type === 'Modal')
    ).toHaveLength(0);

    await view.rerender(modal(false, true));
    await flush();

    expect(view.toJSON()).toBeNull();
    expect(connect.signal!.aborted).toBe(true);
    await view.unmount();
  });

  it('a lock hides the inline view without aborting its connect', async () => {
    resetCoverForTests();
    const { view, connect } = await connecting(true);

    await act(async () => setCovered(true));
    expect(view.toJSON()).toBeNull();
    await act(async () => setCovered(false));

    expect(view.getByText('Close')).toBeTruthy();
    expect(connect.signal!.aborted).toBe(false);
    await view.unmount();
    resetCoverForTests();
  });
});
