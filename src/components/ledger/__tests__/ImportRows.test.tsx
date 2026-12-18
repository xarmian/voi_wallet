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
