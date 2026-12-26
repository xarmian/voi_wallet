import { Platform } from 'react-native';
import { stackAnimations } from '../useStackAnimation';

const os = Platform.OS;
afterEach(() => {
  Platform.OS = os;
});

it('slides pushes from the right and modals from the bottom', () => {
  Platform.OS = 'android';
  expect(stackAnimations(false)).toEqual({
    push: 'slide_from_right',
    modal: 'slide_from_bottom',
  });
});

it('uses the system push for both on iOS, so that a swipe back can be stopped', () => {
  Platform.OS = 'ios';
  expect(stackAnimations(false)).toEqual({
    push: 'slide_from_right',
    modal: 'slide_from_right',
  });
});

it('fades both transitions with reduced motion', () => {
  expect(stackAnimations(true)).toEqual({ push: 'fade', modal: 'fade' });
});
