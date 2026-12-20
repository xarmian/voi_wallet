export type ThemeMode = 'light' | 'dark' | 'system';

// Glass effect configuration for liquid-glass aesthetic
export interface GlassEffect {
  blur: number;
  opacity: number;
  tint: 'light' | 'dark' | 'chromatic';
  backgroundColor: string;
  borderColor: string;
  borderWidth: number;
}

// Shadow style type for reuse
export interface ShadowStyle {
  shadowColor: string;
  shadowOffset: { width: number; height: number };
  shadowOpacity: number;
  shadowRadius: number;
  elevation: number;
}

// Typography style preset
export interface TypographyStyle {
  fontSize: number;
  fontWeight: '400' | '500' | '600' | '700' | '800';
  lineHeight: number;
  letterSpacing: number;
}

export interface GlassLevel {
  fill: string;
  solidFill: string;
  border: string;
  highlight: string;
  specular: string;
  blur: number;
}

export interface Theme {
  glassLevels: Record<1 | 2 | 3, GlassLevel>;
  backdrop: {
    sky: string;
    horizon: string;
    base: string;
    sun: string;
    sunOpacity: number;
    halo: string;
    far: string;
    near: string;
    coast: string;
    sea: string;
    deep: string;
    mist: string;
    stars: number;
    land: number;
  };
  motion: {
    tap: number;
    move: number;
    rise: number;
    hold: number;
    spring: Theme['animation']['spring'];
  };
  mode: 'light' | 'dark';
  backgroundImageUrl?: string;
  colors: {
    primary: string;
    primaryDark: string;
    secondary: string;
    background: string;
    surface: string;
    card: string;
    text: string;
    textSecondary: string;
    textMuted: string;
    placeholder: string;
    border: string;
    borderLight: string;
    success: string;
    warning: string;
    error: string;
    danger: string;
    scrim: string;
    controlBackdrop: string;
    insetFill: string;
    insetBorder: string;
    transactionAlert: string;
    info: string;
    statusBar: 'light-content' | 'dark-content';
    tabIconActive: string;
    tabIconInactive: string;
    tabBackground: string;
    inputBackground: string;
    inputBorder: string;
    buttonBackground: string;
    buttonText: string;
    switchTrackOff: string;
    buttonHighlight: string;
    /** Gold of a favorite star; the same in both modes. */
    favorite: string;
    /** Purple marking application calls in transaction lists. */
    appCall: string;
    /** Purple tint for swap actions. */
    swapAccent: string;
    /** Ink for text and icons drawn on a solid `success` fill. */
    onSuccess: string;
    /** Ink for text and icons drawn on a solid `error` fill. */
    onError: string;
    /** Ink for text and icons drawn on a solid `warning` fill. */
    onWarning: string;
    /** Opaque sheet and dialog content. The scrim uses overlay. */
    modalBackground: string;
    overlay: string;
    shadow: string;
    // Glass-specific colors for liquid-glass aesthetic
    glassBackground: string;
    glassBorder: string;
    glassHighlight: string;
    glassShadow: string;
    // Glow colors for interactive elements
    glowPrimary: string;
    glowSuccess: string;
    glowError: string;
    // Surface variations for depth
    surfaceElevated: string;
    surfacePressed: string;
    surfaceAlt: string;
    surfaceVariant: string;
    // Tinted variants of semantic colors (compose over any surface)
    primaryLight: string;
    infoLight: string;
    successLight: string;
    warningLight: string;
    errorLight: string;
    dangerLight: string;
    // Disabled/inert control state (neutral)
    disabled: string;
  };
  spacing: {
    xs: number;
    sm: number;
    md: number;
    lg: number;
    xl: number;
    xxl: number;
  };
  borderRadius: {
    sm: number;
    md: number;
    lg: number;
    xl: number;
    xxl: number;
    pill: number;
  };
  shadows: {
    sm: ShadowStyle;
    md: ShadowStyle;
    lg: ShadowStyle;
  };
  // Glass effect presets for different intensity levels
  glass: {
    light: GlassEffect;
    medium: GlassEffect;
    heavy: GlassEffect;
    chromatic: GlassEffect;
  };
  // Glow shadows for interactive elements (buttons, cards with emphasis)
  glowShadows: {
    sm: ShadowStyle;
    md: ShadowStyle;
    lg: ShadowStyle;
  };
  // Gradient color arrays for various uses
  gradients: {
    primary: string[];
    /** Deeper stops keep the translucent message time legible. */
    chat: [string, string];
    glass: string[];
    background: string[];
    shimmer: string[];
  };
  // Typography presets for consistent text styling
  typography: {
    display: TypographyStyle;
    heading1: TypographyStyle;
    heading2: TypographyStyle;
    heading3: TypographyStyle;
    body: TypographyStyle;
    bodySmall: TypographyStyle;
    caption: TypographyStyle;
    mono: TypographyStyle;
  };
  // Animation timing presets
  animation: {
    duration: {
      instant: number;
      fast: number;
      normal: number;
      slow: number;
    };
    spring: {
      damping: number;
      stiffness: number;
      mass: number;
    };
  };
}

const motion = {
  tap: 110,
  move: 320,
  rise: 520,
  hold: 950,
  spring: { damping: 25, stiffness: 260, mass: 1 },
};

const shared = {
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 },
  borderRadius: { sm: 8, md: 13, lg: 18, xl: 26, xxl: 34, pill: 100 },
  typography: {
    display: {
      fontSize: 48,
      fontWeight: '800',
      lineHeight: 56,
      letterSpacing: -2.64,
    },
    heading1: {
      fontSize: 32,
      fontWeight: '800',
      lineHeight: 40,
      letterSpacing: -1.44,
    },
    heading2: {
      fontSize: 21,
      fontWeight: '700',
      lineHeight: 28,
      letterSpacing: -0.735,
    },
    heading3: {
      fontSize: 18,
      fontWeight: '700',
      lineHeight: 24,
      letterSpacing: -0.63,
    },
    body: {
      fontSize: 16,
      fontWeight: '500',
      lineHeight: 24,
      letterSpacing: -0.288,
    },
    bodySmall: {
      fontSize: 14,
      fontWeight: '500',
      lineHeight: 20,
      letterSpacing: -0.252,
    },
    caption: {
      fontSize: 12,
      fontWeight: '500',
      lineHeight: 16,
      letterSpacing: -0.096,
    },
    mono: { fontSize: 14, fontWeight: '500', lineHeight: 20, letterSpacing: 0 },
  },
  motion,
  animation: {
    duration: {
      instant: motion.tap,
      fast: 160,
      normal: motion.move,
      slow: motion.rise,
    },
    spring: motion.spring,
  },
} satisfies Pick<
  Theme,
  'spacing' | 'borderRadius' | 'typography' | 'motion' | 'animation'
>;

function shadow(
  color: string,
  height: number,
  blur: number,
  elevation: number
): ShadowStyle {
  return {
    shadowColor: color.slice(0, 7),
    shadowOffset: { width: 0, height },
    shadowOpacity: parseInt(color.slice(7), 16) / 255,
    shadowRadius: blur / 2,
    elevation,
  };
}

// Expo uses a 0–100 intensity scale. Keep the radius in pixels on the level.
export function blurIntensity(level: GlassLevel) {
  return Math.min(100, level.blur * 3);
}

function glassPresets(
  levels: Theme['glassLevels'],
  mode: Theme['mode']
): Theme['glass'] {
  function preset(
    level: GlassLevel,
    tint: GlassEffect['tint'] = mode
  ): GlassEffect {
    return {
      blur: blurIntensity(level),
      opacity: parseInt(level.fill.slice(7), 16) / 255,
      tint,
      backgroundColor: level.fill,
      borderColor: level.border,
      borderWidth: 1,
    };
  }
  return {
    light: preset(levels[1]),
    medium: preset(levels[2]),
    heavy: preset(levels[3]),
    chromatic: preset(levels[2], 'chromatic'),
  };
}

// Network identity marks stay consistent across badge and list layouts.
export const networkMarks = {
  test: '#F59E0B',
  unverifiedDark: '#94A3B8',
} as const;

// Wallpaper gradients keep the same stops at every user-selected opacity.
export const wallpaper = {
  light: {
    labelHalo: 'rgba(255, 255, 255, 0.95)',
    overlay: (intensity: number) => `rgba(255, 255, 255, ${intensity * 0.7})`,
    bottom: ['rgba(219, 234, 255, 0)', 'rgba(219, 234, 255, 0.85)'],
    top: [
      'rgba(243, 248, 255, 0.88)',
      'rgba(243, 248, 255, 0.78)',
      'rgba(243, 248, 255, 0)',
    ],
    vignette: (opacity: number) => `rgba(219, 234, 255, ${opacity})`,
  },
  dark: {
    labelHalo: 'rgba(1, 7, 29, 0.95)',
    overlay: (intensity: number) => `rgba(12, 24, 51, ${intensity * 0.8})`,
    bottom: ['rgba(12, 24, 51, 0)', 'rgba(12, 24, 51, 0.9)'],
    top: ['rgba(12, 24, 51, 0.7)', 'rgba(12, 24, 51, 0)'],
  },
  vignette: (opacity: number) => `rgba(1, 7, 29, ${opacity})`,
  clear: 'transparent',
} as const;

// Camera controls and modal scrims keep the same contrast in either mode.
export const scrims = {
  medium: 'rgba(0, 0, 0, 0.5)',
  strong: 'rgba(0, 0, 0, 0.6)',
  heavy: 'rgba(0, 0, 0, 0.7)',
} as const;

const lightEdge = {
  border: '#5077a657',
  highlight: '#719ac66b',
  specular: '#ffffff54',
};
const lightGlass = {
  1: { ...lightEdge, fill: '#f8fbffad', solidFill: '#f8fbffe6', blur: 10 },
  2: { ...lightEdge, fill: '#f9fcffda', solidFill: '#f9fcfff2', blur: 19 },
  3: { ...lightEdge, fill: '#f3f8ffed', solidFill: '#f3f8fff7', blur: 28 },
};
const darkEdge = {
  border: '#699ee36b',
  highlight: '#82b5f47a',
  specular: '#b2d6ff12',
};
const darkGlass = {
  1: { ...darkEdge, fill: '#182c53c3', solidFill: '#182c53eb', blur: 10 },
  2: { ...darkEdge, fill: '#122342df', solidFill: '#122342f5', blur: 19 },
  3: { ...darkEdge, fill: '#11213df2', solidFill: '#11213dfa', blur: 28 },
};

export const lightTheme: Theme = {
  ...shared,
  mode: 'light',
  glassLevels: lightGlass,
  glass: glassPresets(lightGlass, 'light'),
  backdrop: {
    sky: '#b6d6ff',
    horizon: '#fdf2df',
    base: '#dbeaff',
    sun: '#fffce6',
    sunOpacity: 1,
    halo: '#ffdf97',
    far: '#b1adea',
    near: '#708bdb',
    coast: '#385fb8',
    sea: '#88d8ff',
    deep: '#416be5',
    mist: '#eef6ff',
    stars: 0,
    land: 0.66,
  },
  colors: {
    primary: '#244bd6',
    primaryDark: '#2047c2',
    secondary: '#2047c2',
    background: '#dbeaff',
    surface: '#f4f8ff',
    card: '#ffffff',
    text: '#0e2045',
    textSecondary: '#32476b',
    textMuted: '#425876',
    placeholder: '#425876',
    border: '#203f7420',
    success: '#05684f',
    warning: '#803901',
    error: '#a91b38',
    danger: '#DC2626',
    scrim: '#000000',
    controlBackdrop: 'rgba(255, 255, 255, 0.85)',
    insetFill: 'rgba(255, 255, 255, 0.4)',
    insetBorder: 'rgba(255, 255, 255, 0.5)',
    transactionAlert: 'rgba(255,59,48,0.1)',
    info: '#2047c2',
    tabIconActive: '#244bd6',
    tabIconInactive: '#425876',
    inputBorder: '#203f7420',
    buttonBackground: '#244bd6',
    buttonText: '#ffffff',
    switchTrackOff: '#71819f',
    buttonHighlight: '#ffffff5c',
    favorite: '#FFA500',
    appCall: '#8B5CF6',
    swapAccent: '#AF52DE',
    onSuccess: '#ffffff',
    onWarning: '#ffffff',
    onError: '#ffffff',
    modalBackground: '#ffffff',
    overlay: '#091a3e52',
    surfaceElevated: '#ffffff',
    surfaceAlt: '#eef6ff',
    surfaceVariant: '#dce8ff',
    primaryLight: '#dce8ff',
    infoLight: '#dce8ff',
    successLight: '#05684f24',
    warningLight: '#80390124',
    errorLight: '#a91b3824',
    dangerLight: '#a91b3824',
    glowSuccess: '#05684f55',
    glowError: '#a91b3855',
    disabled: '#0e20451a',
    borderLight: '#203f7414',
    surfacePressed: '#0e204510',

    statusBar: 'dark-content',
    tabBackground: lightGlass[3].fill,
    inputBackground: lightGlass[1].fill,
    glassBackground: lightGlass[2].fill,
    glassBorder: lightEdge.border,
    glassHighlight: lightEdge.highlight,
    shadow: '#244c93',
    glassShadow: '#244c9320',
    glowPrimary: '#1b4fdb33',
  },
  shadows: {
    sm: shadow('#1b43830e', 1, 3, 1),
    md: shadow('#244c9320', 6, 20, 3),
    lg: shadow('#15367c29', 12, 32, 6),
  },
  glowShadows: {
    sm: shadow('#1b4fdb33', 3, 8, 2),
    md: shadow('#1b4fdb33', 5, 12, 4),
    lg: shadow('#1b4fdb33', 8, 24, 6),
  },
  gradients: {
    primary: ['#3566ed', '#244bd6'],
    chat: ['#2445ba', '#1d399f'],
    glass: [lightEdge.specular, 'transparent'],
    background: ['#b6d6ff', '#dbeaff'],
    shimmer: ['transparent', lightEdge.specular, 'transparent'],
  },
};
export const darkTheme: Theme = {
  ...shared,
  mode: 'dark',
  glassLevels: darkGlass,
  glass: glassPresets(darkGlass, 'dark'),
  backdrop: {
    sky: '#091634',
    horizon: '#394d95',
    base: '#0c1833',
    sun: '#d7f5ff',
    sunOpacity: 0.35,
    halo: '#749fff',
    far: '#5d65b4',
    near: '#38478c',
    coast: '#202e68',
    sea: '#5086db',
    deep: '#152976',
    mist: '#122040',
    stars: 1,
    land: 0.82,
  },
  colors: {
    primary: '#315be0',
    primaryDark: '#a1c4ff',
    secondary: '#a1c4ff',
    background: '#0c1833',
    surface: '#142448',
    card: '#20335a',
    text: '#f5f8ff',
    textSecondary: '#d2e0ff',
    textMuted: '#b6c7e6',
    placeholder: '#b6c7e6',
    border: '#bddeff29',
    success: '#69ecc1',
    warning: '#ffbf77',
    error: '#ffadbc',
    danger: '#EF4444',
    scrim: '#000000',
    controlBackdrop: 'rgba(40, 40, 50, 0.9)',
    insetFill: 'rgba(255, 255, 255, 0.1)',
    insetBorder: 'rgba(255, 255, 255, 0.15)',
    transactionAlert: 'rgba(255,69,58,0.15)',
    info: '#a1c4ff',
    tabIconActive: '#a1c4ff',
    tabIconInactive: '#b6c7e6',
    inputBorder: '#bddeff29',
    buttonBackground: '#315be0',
    buttonText: '#ffffff',
    switchTrackOff: '#6a7da8',
    buttonHighlight: '#ffffff5c',
    favorite: '#FFA500',
    appCall: '#8B5CF6',
    swapAccent: '#AF52DE',
    onSuccess: '#062d25',
    onWarning: '#362004',
    onError: '#41051a',
    modalBackground: '#20335a',
    overlay: '#01071d80',
    surfaceElevated: '#20335a',
    surfaceAlt: '#122040',
    surfaceVariant: '#294575',
    primaryLight: '#294575',
    infoLight: '#294575',
    successLight: '#69ecc124',
    warningLight: '#ffbf7724',
    errorLight: '#ffadbc24',
    dangerLight: '#ff2a4a4d',
    glowSuccess: '#69ecc155',
    glowError: '#ffadbc55',
    disabled: '#f5f8ff1a',
    borderLight: '#bddeff14',
    surfacePressed: '#f5f8ff10',

    statusBar: 'light-content',
    tabBackground: darkGlass[3].fill,
    inputBackground: darkGlass[1].fill,
    glassBackground: darkGlass[2].fill,
    glassBorder: darkEdge.border,
    glassHighlight: darkEdge.highlight,
    shadow: '#010924',
    glassShadow: '#0109243d',
    glowPrimary: '#247bff4d',
  },
  shadows: {
    sm: shadow('#01092424', 1, 3, 1),
    md: shadow('#0109243d', 6, 20, 3),
    lg: shadow('#01091e73', 12, 32, 6),
  },
  glowShadows: {
    sm: shadow('#247bff4d', 3, 8, 2),
    md: shadow('#247bff4d', 6, 18, 4),
    lg: shadow('#247bff4d', 8, 24, 6),
  },
  gradients: {
    primary: ['#426bf4', '#315be0'],
    chat: ['#2847ba', '#203ba4'],
    glass: [darkEdge.specular, 'transparent'],
    background: ['#091634', '#0c1833'],
    shimmer: ['transparent', darkEdge.specular, 'transparent'],
  },
};
