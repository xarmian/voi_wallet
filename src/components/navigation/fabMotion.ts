import { interpolate } from 'react-native-reanimated';

/**
 * A menu card's motion at its staggered progress (0 closed, 1 open). Under
 * reduced motion the card stays in place at full size and only fades.
 */
export function menuItemMotion(
  progress: number,
  targetY: number,
  reduced: boolean
) {
  'worklet';
  if (reduced) {
    return {
      translateY: targetY,
      scale: 1,
      opacity: interpolate(progress, [0, 1], [0, 1], 'clamp'),
    };
  }
  return {
    translateY: interpolate(progress, [0, 1], [0, targetY]),
    scale: interpolate(progress, [0, 0.5, 1], [0.5, 0.9, 1]),
    opacity: interpolate(progress, [0, 0.4, 1], [0, 0.7, 1]),
  };
}

/** The center button turns as the menu opens, unless motion is reduced. */
export function buttonRotationFor(open: boolean, reduced: boolean) {
  return open && !reduced ? 180 : 0;
}
