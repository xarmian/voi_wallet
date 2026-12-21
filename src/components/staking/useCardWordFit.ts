import { useContentWidth } from '@/hooks/useContentWidth';
import { useCallback } from 'react';
import { useTheme } from '@/contexts/ThemeContext';
import { useEnlargedText, wordFitMultiplier } from '@/hooks/useEnlargedText';

/**
 * The `maxFontSizeMultiplier` for a text in a staking card: above the default
 * text size, the largest at which its longest word fits the card, so a long
 * amount never splits inside its digits. Undefined at the default size.
 */
export function useCardWordFit(): (
  text: string,
  fontSize: number
) => number | undefined {
  const enlarged = useEnlargedText();
  const width = useContentWidth();
  const { theme } = useTheme();
  // The column less the screen's padding and the card's, each spacing.md on
  // both sides.
  const contentWidth = width - 4 * theme.spacing.md;
  return useCallback(
    (text, fontSize) =>
      enlarged ? wordFitMultiplier(text, fontSize, contentWidth) : undefined,
    [enlarged, contentWidth]
  );
}
