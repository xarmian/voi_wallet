import { lightTheme, type Theme } from '@/constants/themes';

/**
 * lightTheme with a different ink for each solid fill, and none of them white,
 * so a label that takes the wrong one is caught.
 */
export const FILL_INK_THEME: Theme = {
  ...lightTheme,
  colors: {
    ...lightTheme.colors,
    buttonText: '#0B1C2D',
    onSuccess: '#1C2D0B',
    onError: '#2D0B1C',
    onWarning: '#2D1C0B',
  },
};
