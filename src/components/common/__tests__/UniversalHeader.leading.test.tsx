import React from 'react';
import { Text } from 'react-native';
import { render } from '@testing-library/react-native';
import UniversalHeader from '../UniversalHeader';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/account/AccountSelector', () => ({
  default: () => null,
  ACCOUNT_SELECTOR_WIDTH: 58,
}));

it.each([true, false])(
  'places only the requested content between back and title when leading is %s',
  async (leading) => {
    const view = await render(
      <UniversalHeader
        title="Chat"
        showBackButton
        showAccountSelector={false}
        leading={leading ? <Text>Avatar</Text> : undefined}
      />
    );
    const back = view.getByLabelText('Go back');
    const title = view.getByText('Chat').parent!;
    expect(back.parent?.children).toEqual(
      leading ? [back, view.getByText('Avatar').parent, title] : [back, title]
    );
  }
);
