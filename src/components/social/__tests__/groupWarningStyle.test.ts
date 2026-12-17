import { darkTheme, lightTheme } from '@/constants/themes';
import { compositeOver, contrastRatio } from '@/utils/colorContrast';
import { groupStyles } from '../GroupDetails';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

describe.each([lightTheme, darkTheme])('$mode group warning style', (theme) => {
  const { warning } = groupStyles(theme);

  it('keeps the warning tint so approval warnings stand out from glass sections', () => {
    expect(warning.backgroundColor).toBe(theme.colors.warningLight);
    expect(warning.backgroundColor).not.toBe(theme.glassLevels[2].fill);
  });

  it('keeps warning text readable on its tint over the page', () => {
    const tint = compositeOver(
      String(warning.backgroundColor),
      theme.colors.background
    );
    expect(contrastRatio(String(warning.color), tint)).toBeGreaterThanOrEqual(
      4.5
    );
  });
});
