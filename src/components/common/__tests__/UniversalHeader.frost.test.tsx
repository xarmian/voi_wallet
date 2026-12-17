import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { makeMutable } from 'react-native-reanimated';
import UniversalHeader from '../UniversalHeader';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/account/AccountSelector', () => ({
  default: () => null,
  ACCOUNT_SELECTOR_WIDTH: 58,
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 47 }),
}));

it('omits the frost layer without scroll input', async () => {
  await render(
    <UniversalHeader title="Settings" showAccountSelector={false} />
  );
  expect(
    screen.queryByTestId('header-frost', { includeHiddenElements: true })
  ).toBeNull();
});

it('places one noninteractive decorative frost layer behind the row and safe area', async () => {
  await render(
    <UniversalHeader
      title="Settings"
      showAccountSelector={false}
      scrollY={makeMutable(79)}
    />
  );
  const layer = screen.getByTestId('header-frost', {
    includeHiddenElements: true,
  });
  expect(layer.props).toMatchObject({
    pointerEvents: 'none',
    accessibilityElementsHidden: true,
    importantForAccessibility: 'no-hide-descendants',
  });
  expect(layer).toHaveStyle({ top: -47 });
  expect(screen.queryByTestId('header-frost')).toBeNull();
});
