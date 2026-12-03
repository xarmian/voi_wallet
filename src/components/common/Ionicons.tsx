import React from 'react';
import type { ColorValue, TextProps } from 'react-native';
import { Ionicons as VectorIonicons } from '@expo/vector-icons';

export type IoniconsProps = TextProps & {
  name: string;
  size?: number;
  color?: ColorValue;
};

type IoniconsStatics = {
  glyphMap: Record<string, number | string>;
  getRawGlyphMap: () => Record<string, number | string>;
  getFontFamily: () => string;
  loadFont: () => Promise<void>;
  font: Record<string, unknown>;
};

// An icon-font glyph is private-use text, which screen readers announce
// (Android folds it into the enclosing touchable's description). Every icon in
// the app is decorative, so the glyph is hidden here; label the touchable
// instead. A caller can still override these props explicitly.
export function Ionicons(props: IoniconsProps) {
  return (
    <VectorIonicons
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      {...props}
    />
  );
}

// Under tests that mock @expo/vector-icons as a string these are undefined.
const statics = VectorIonicons as Partial<IoniconsStatics> | undefined;
Ionicons.glyphMap = statics?.glyphMap as IoniconsStatics['glyphMap'];
Ionicons.getRawGlyphMap =
  statics?.getRawGlyphMap as IoniconsStatics['getRawGlyphMap'];
Ionicons.getFontFamily =
  statics?.getFontFamily as IoniconsStatics['getFontFamily'];
Ionicons.loadFont = statics?.loadFont as IoniconsStatics['loadFont'];
Ionicons.font = statics?.font as IoniconsStatics['font'];
