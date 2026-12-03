/**
 * The device list holds one discovery lease while mounted and releases it
 * exactly once on unmount, whether the start settled before or after.
 */
import React from 'react';
import { render } from '@testing-library/react-native';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    getDevices: jest.fn(() => []),
    on: jest.fn(() => () => {}),
    initialize: jest.fn(async () => {}),
    startDiscovery: jest.fn(),
  },
}));

import { ledgerTransportService } from '@/services/ledger/transport';
import DeviceDiscovery from '../DeviceDiscovery';

const service = ledgerTransportService as unknown as Record<string, jest.Mock>;

const flush = async () => {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
};

/** A discovery start that stays pending until the test settles it. */
const pendingStart = () => {
  const handle: {
    resolve: (release: () => void) => void;
    reject: (error: Error) => void;
  } = { resolve: () => {}, reject: () => {} };
  service.startDiscovery.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        handle.resolve = resolve;
        handle.reject = reject;
      })
  );
  return handle;
};

beforeEach(() => {
  service.startDiscovery.mockReset();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('DeviceDiscovery discovery lease', () => {
  it('unmount after the start resolves releases once', async () => {
    const release = jest.fn();
    service.startDiscovery.mockResolvedValueOnce(release);
    const view = await render(<DeviceDiscovery />);
    await flush();
    expect(service.startDiscovery).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();

    await view.unmount();
    await flush();

    expect(release).toHaveBeenCalledTimes(1);
  });

  it('unmount before the start resolves releases once it does', async () => {
    const start = pendingStart();
    const view = await render(<DeviceDiscovery />);
    await flush();
    expect(service.startDiscovery).toHaveBeenCalledTimes(1);

    await view.unmount();
    const release = jest.fn();
    start.resolve(release);
    await flush();

    expect(release).toHaveBeenCalledTimes(1);
  });

  it('a rejected start leaves nothing to release on unmount', async () => {
    const start = pendingStart();
    const view = await render(<DeviceDiscovery />);
    await flush();

    start.reject(new Error('discovery start failed'));
    await flush();
    await expect(view.unmount()).resolves.toBeUndefined();
    await flush();

    expect(service.startDiscovery).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      'Failed to start Ledger discovery',
      expect.any(Error)
    );
  });

  it('unmount while a rejected start is pending releases nothing', async () => {
    const start = pendingStart();
    const view = await render(<DeviceDiscovery />);
    await flush();

    await view.unmount();
    start.reject(new Error('discovery start failed'));
    await flush();

    expect(service.startDiscovery).toHaveBeenCalledTimes(1);
  });
});
