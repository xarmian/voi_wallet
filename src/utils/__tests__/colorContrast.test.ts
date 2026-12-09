import {
  compositeOver,
  contrastRatio,
  parseColor,
  relativeLuminance,
} from '../colorContrast';

describe('colorContrast', () => {
  it('measures black on white as 21:1', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 2);
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 2);
  });

  it('measures #777777 on white just under AA (about 4.48:1)', () => {
    const ratio = contrastRatio('#777777', '#FFFFFF');
    expect(ratio).toBeGreaterThan(4.47);
    expect(ratio).toBeLessThan(4.5);
  });

  it('gives identical colours a ratio of 1', () => {
    expect(contrastRatio('#FF9F0A', '#FF9F0A')).toBeCloseTo(1, 5);
  });

  it('composites #FF0000 at 0.5 over white to (255,128,128) within 1', () => {
    for (const fg of ['rgba(255, 0, 0, 0.5)', '#FF000080']) {
      const out = parseColor(compositeOver(fg, '#FFFFFF'));
      expect(out).not.toBeNull();
      expect(out!.r).toBe(255);
      expect(Math.abs(out!.g - 128)).toBeLessThanOrEqual(1);
      expect(Math.abs(out!.b - 128)).toBeLessThanOrEqual(1);
    }
  });

  it('treats an opaque foreground as covering the background', () => {
    expect(compositeOver('#123456', '#FFFFFF')).toBe('#123456');
  });

  it('parses the colour forms the themes use', () => {
    expect(parseColor('#FFF')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor('#FF9F0A')).toEqual({ r: 255, g: 159, b: 10, a: 1 });
    expect(parseColor('#FF9F0A20')!.a).toBeCloseTo(0x20 / 255, 5);
    expect(parseColor('rgba(255, 159, 10, 0.14)')).toEqual({
      r: 255,
      g: 159,
      b: 10,
      a: 0.14,
    });
    expect(parseColor('rgb(1, 2, 3)')).toEqual({ r: 1, g: 2, b: 3, a: 1 });
    expect(parseColor('not-a-colour')).toBeNull();
  });

  it('throws rather than guessing on an unparseable colour', () => {
    expect(() => relativeLuminance('nope')).toThrow(/Unparseable/);
  });
});
