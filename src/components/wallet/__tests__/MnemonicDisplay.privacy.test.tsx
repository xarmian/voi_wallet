import React from 'react';
import { StyleSheet } from 'react-native';
import { render, fireEvent } from '@testing-library/react-native';
import MnemonicDisplay from '../MnemonicDisplay';
import { lightTheme, darkTheme } from '@/constants/themes';

let mockTheme = lightTheme;
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));
jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: jest.fn() }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

it.each([{ theme: lightTheme }, { theme: darkTheme }])(
  'conceals the grid in $theme.mode mode and keeps the reveal control',
  async ({ theme }) => {
    mockTheme = theme;
    const toggle = jest.fn();
    const element = (hidden: boolean) => (
      <MnemonicDisplay
        mnemonic="synthetic"
        layout="grid"
        isBlurred={hidden}
        showRevealButton
        onToggleReveal={toggle}
      />
    );
    const view = await render(element(true));
    const grid = view.getByTestId('mnemonic-grid', {
      includeHiddenElements: true,
    });
    expect(StyleSheet.flatten(grid.props.style).opacity).toBe(0.3);
    const cover = view.getByText(
      'Tap "Reveal" to show your recovery phrase'
    ).parent!;
    const style = StyleSheet.flatten(cover.props.style);
    expect(style).toMatchObject({
      position: 'absolute',
      top: 0,
      bottom: 0,
      left: 0,
      right: 0,
    });
    expect(cover.parent).toBe(grid.parent);
    expect(cover.parent!.children.indexOf(cover)).toBeGreaterThan(
      grid.parent!.children.indexOf(grid)
    );
    // The cover is fully opaque: no word shows through it at any zoom.
    expect(style.backgroundColor).toBe(theme.colors.card);
    expect(style.backgroundColor).toMatch(/^#[0-9a-f]{6}$/i);
    // Hidden words are also hidden from screen readers.
    expect(grid.props.accessibilityElementsHidden).toBe(true);
    expect(grid.props.importantForAccessibility).toBe('no-hide-descendants');
    await fireEvent.press(view.getByText('Reveal'));
    expect(toggle).toHaveBeenCalledTimes(1);
    await view.rerender(element(false));
    const shown = view.getByTestId('mnemonic-grid');
    expect(shown.props.accessibilityElementsHidden).toBe(false);
    expect(shown.props.importantForAccessibility).toBe('auto');
    await fireEvent.press(view.getByText('Hide'));
    expect(toggle).toHaveBeenCalledTimes(2);
  }
);
