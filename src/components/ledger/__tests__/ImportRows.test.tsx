import React from 'react';
import { Platform, StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import AccountImportItem from '@/components/account/AccountImportItem';
import DeviceDiscovery from '../DeviceDiscovery';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('expo-blur', () => ({
  BlurView: () =>
    require('react').createElement(require('react-native').View, {
      testID: 'blur',
    }),
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    getDevices: () => [
      {
        id: 'device',
        name: 'Fixture',
        type: 'ble',
        connected: true,
        lastSeen: 0,
      },
    ],
    on: () => () => {},
  },
}));

afterEach(() => {
  jest.restoreAllMocks();
});
it.each(['device', 'account'])(
  'uses glass without blur for an iOS %s row',
  async (kind) => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const view = await render(
      kind === 'device' ? (
        <DeviceDiscovery autoInitialize={false} />
      ) : (
        <AccountImportItem
          account={{
            id: 'account',
            address: 'A'.repeat(58),
            type: 'standard',
            isValid: true,
          }}
          isSelected={false}
          onToggleSelection={jest.fn()}
          onNameChange={jest.fn()}
        />
      )
    );
    expect(
      view.getByText(kind === 'device' ? 'Fixture' : 'Full Account')
    ).toBeVisible();
    expect(
      view.queryAllByTestId('blur', { includeHiddenElements: true })
    ).toHaveLength(0);
    expect(
      view.container.queryAll(
        (n) =>
          StyleSheet.flatten(n.props.style)?.backgroundColor ===
          lightTheme.glassLevels[2].fill
      )
    ).toHaveLength(1);
  }
);

it('keeps the iOS switch background to the control while the row stays 44 tall', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  const view = await render(
    <AccountImportItem
      account={{
        id: 'account',
        address: 'A'.repeat(58),
        type: 'standard',
        isValid: true,
      }}
      isSelected={false}
      onToggleSelection={jest.fn()}
      onNameChange={jest.fn()}
    />
  );
  const control = view.getByRole('switch');
  const style = StyleSheet.flatten(control.props.style);
  // The iOS Switch paints ios_backgroundColor over its whole frame, so a
  // height on the control itself would show as a block around the toggle.
  expect(style.backgroundColor).toBe(lightTheme.colors.switchTrackOff);
  expect(style.minHeight).toBeUndefined();
  expect(style.height).toBeUndefined();
  expect(control.parent).toHaveStyle({ minHeight: 44 });
});
