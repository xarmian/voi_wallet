import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { render } from '@testing-library/react-native';
import type { SharedValue } from 'react-native-reanimated';
import { SwipeReveal } from '../SwipeReveal';

jest.mock('react-native-reanimated', () =>
  require('react-native-reanimated/mock')
);

it.each([
  [0, 0],
  [0.1, 1],
  [1, 1],
])('at progress %s the action has opacity %s', async (value, opacity) => {
  const v = await render(
    <SwipeReveal progress={{ value } as SharedValue<number>}>
      <Text>Hide</Text>
    </SwipeReveal>
  );
  expect(StyleSheet.flatten(v.getByText('Hide').parent!.props.style)).toEqual(
    expect.objectContaining({ opacity })
  );
});
