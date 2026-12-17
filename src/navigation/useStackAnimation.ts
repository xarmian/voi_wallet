import { useReducedMotion } from '@/hooks/useReducedMotion';

export function stackAnimations(reduced: boolean) {
  return {
    push: reduced ? 'fade' : 'slide_from_right',
    modal: reduced ? 'fade' : 'slide_from_bottom',
  } as const;
}

export function useStackAnimation() {
  return stackAnimations(useReducedMotion());
}
