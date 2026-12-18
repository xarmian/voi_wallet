import React from 'react';
import { render } from '@testing-library/react-native';
import { darkTheme } from '@/constants/themes';
import { CoastBackdrop } from '../CoastBackdrop';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').darkTheme }),
}));

it('dims the moon and halo only in the world scene', async () => {
  async function opacities(variant: 'world' | 'hero') {
    const { container } = await render(<CoastBackdrop variant={variant} />);
    return container
      .queryAll((node) => node.type === 'RNSVGEllipse')
      .map((node) => node.props.opacity);
  }
  const opacity = darkTheme.backdrop.sunOpacity;
  expect(opacity).toBeDefined();
  expect(await opacities('world')).toEqual([opacity, opacity]);
  expect(await opacities('hero')).toEqual([undefined, undefined]);
});
