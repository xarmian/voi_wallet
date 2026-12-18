import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import { lightTheme, darkTheme } from '@/constants/themes';
import { AnimatedQRCode } from '../AnimatedQRCode';

let mockTheme = lightTheme;
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));
jest.mock(
  'react-native-qrcode-svg',
  () => (props: object) =>
    require('react').createElement(require('react-native').View, {
      ...props,
      testID: 'qr',
    })
);
jest.mock('@/services/remoteSigner/animatedQR', () => ({
  AnimatedQRService: {
    encode: () => ({
      frames: ['one', 'two'],
      frameCount: 2,
      fps: 2,
      originalSize: 500,
      isAnimated: true,
    }),
  },
}));

it.each([lightTheme, darkTheme])(
  'keeps an unobstructed black-on-white animated code and reachable controls in $mode mode',
  async (theme) => {
    mockTheme = theme;
    const screen = await render(<AnimatedQRCode data="fixture" />);
    const qr = screen.getByTestId('qr');
    expect(qr.props).toMatchObject({
      size: 220,
      color: '#000000',
      backgroundColor: 'white',
    });
    const zone = qr.parent!;
    expect(zone.children).toEqual([qr]);
    expect(StyleSheet.flatten(zone.props.style)).toMatchObject({
      padding: 16,
      backgroundColor: 'white',
    });
    expect(StyleSheet.flatten(zone.props.style).borderWidth).toBeUndefined();
    for (const child of zone.parent!.children) {
      if (typeof child !== 'string')
        expect(StyleSheet.flatten(child.props.style)?.position).not.toBe(
          'absolute'
        );
    }
    for (const label of ['Previous frame', 'Pause', 'Next frame']) {
      const style = StyleSheet.flatten(
        screen.getByLabelText(label).props.style
      );
      expect(style.width).toBeGreaterThanOrEqual(44);
      expect(style.height).toBeGreaterThanOrEqual(44);
    }
  }
);
