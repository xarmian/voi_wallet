import React from 'react';
import { render } from '@testing-library/react-native';

import { Ionicons } from '../Ionicons';

jest.mock('@expo/vector-icons', () => {
  const { createElement } = require('react');
  const MockIonicons = (props: Record<string, unknown>) =>
    createElement('MockIonicons', props);
  MockIonicons.glyphMap = { home: 1 };
  return { Ionicons: MockIonicons };
});

describe('Ionicons accessibility', () => {
  it('hides the glyph from screen readers and passes props through', async () => {
    const style = { margin: 1 };
    const { getByTestId } = await render(
      <Ionicons name="home" size={20} color="red" style={style} testID="icon" />
    );
    const icon = getByTestId('icon', { includeHiddenElements: true });

    expect(icon.props.accessibilityElementsHidden).toBe(true);
    expect(icon.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(icon.props.name).toBe('home');
    expect(icon.props.size).toBe(20);
    expect(icon.props.color).toBe('red');
    expect(icon.props.style).toBe(style);
    expect(icon.props.testID).toBe('icon');
  });

  it('exposes the underlying glyphMap', () => {
    const mocked = jest.requireMock('@expo/vector-icons');
    expect(Ionicons.glyphMap).toBe(mocked.Ionicons.glyphMap);
    expect(Ionicons.glyphMap).toEqual({ home: 1 });
  });

  it('lets an explicit caller prop override the default', async () => {
    const { getByTestId } = await render(
      <Ionicons
        name="home"
        size={20}
        testID="icon"
        importantForAccessibility="yes"
      />
    );

    expect(
      getByTestId('icon', { includeHiddenElements: true }).props
        .importantForAccessibility
    ).toBe('yes');
  });
});
