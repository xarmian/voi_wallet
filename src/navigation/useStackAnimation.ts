import { Platform } from 'react-native';
import { useReducedMotion } from '@/hooks/useReducedMotion';

export function stackAnimations(reduced: boolean) {
  // On iOS a swipe back follows the finger only with the system's own push.
  // With a slide from the bottom, the start of a swipe closes the screen.
  const modal =
    Platform.OS === 'ios' ? 'slide_from_right' : 'slide_from_bottom';
  return {
    push: reduced ? 'fade' : 'slide_from_right',
    modal: reduced ? 'fade' : modal,
  } as const;
}

export function useStackAnimation() {
  return stackAnimations(useReducedMotion());
}
