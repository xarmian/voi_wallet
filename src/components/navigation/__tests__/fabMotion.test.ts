import { buttonRotationFor, menuItemMotion } from '../fabMotion';

describe('menuItemMotion', () => {
  it('slides and scales items into place with full motion', () => {
    expect(menuItemMotion(0, -120, false)).toEqual({
      translateY: 0,
      scale: 0.5,
      opacity: 0,
    });
    expect(menuItemMotion(1, -120, false)).toEqual({
      translateY: -120,
      scale: 1,
      opacity: 1,
    });
  });

  it('only fades items, already in place, under reduced motion', () => {
    for (const progress of [0, 0.25, 0.5, 1]) {
      const motion = menuItemMotion(progress, -120, true);
      expect(motion.translateY).toBe(-120);
      expect(motion.scale).toBe(1);
    }
    expect(menuItemMotion(0, -120, true).opacity).toBe(0);
    expect(menuItemMotion(1, -120, true).opacity).toBe(1);
  });
});

describe('buttonRotationFor', () => {
  it('turns the button when the menu opens, unless motion is reduced', () => {
    expect(buttonRotationFor(true, false)).toBe(180);
    expect(buttonRotationFor(false, false)).toBe(0);
    expect(buttonRotationFor(true, true)).toBe(0);
  });
});
