import { frostOpacity } from '../useHeaderFrost';

it.each([
  [-10, 0],
  [0, 0],
  [32.5, 0.4125],
  [65, 0.825],
  [79, 1],
  [130, 1],
])('maps scroll position %s to opacity %s', (y, expected) => {
  expect(frostOpacity(y)).toBeCloseTo(expected);
});
