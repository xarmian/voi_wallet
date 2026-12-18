import { render } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import { createToastConfig } from '../toastConfig';

it.each(['success', 'error', 'info'] as const)(
  'shows both lines on the %s toast on an opaque card with its semantic accent',
  async (type) => {
    const config = createToastConfig(lightTheme);
    const view = await render(
      config[type]({ text1: 'Transfer', text2: 'View details' })
    );
    expect(view.getByText('Transfer')).toBeTruthy();
    expect(view.getByText('View details')).toBeTruthy();
    expect(view.getByTestId('toastTouchableContainer')).toHaveStyle({
      backgroundColor: lightTheme.colors.card,
      borderLeftColor: lightTheme.colors[type],
    });
  }
);
