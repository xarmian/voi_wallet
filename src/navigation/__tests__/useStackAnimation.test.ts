import { stackAnimations } from '../useStackAnimation';

it('slides pushes from the right and modals from the bottom', () => {
  expect(stackAnimations(false)).toEqual({
    push: 'slide_from_right',
    modal: 'slide_from_bottom',
  });
});

it('fades both transitions with reduced motion', () => {
  expect(stackAnimations(true)).toEqual({ push: 'fade', modal: 'fade' });
});
