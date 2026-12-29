import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';
import { useContentWidth, useFullWidthBar } from '@/hooks/useContentWidth';
import { useEnlargedText, wordFitMultiplier } from '@/hooks/useEnlargedText';

interface BackupFlowHeaderProps {
  title: string;
  /** Shows the back button when given. */
  onBack?: () => void;
  backLabel?: string;
  backTestID?: string;
  /** Wrap an enlarged title between words instead of past the screen edge. */
  fitTitle?: boolean;
}

/** The header shared by every step that shows or checks a recovery phrase. */
export default function BackupFlowHeader({
  title,
  onBack,
  backLabel = 'Go back',
  backTestID,
  fitTitle = true,
}: BackupFlowHeaderProps) {
  const { theme } = useTheme();
  const fit = useEnlargedText() && fitTitle;
  const width = useContentWidth();
  const fullWidthBar = useFullWidthBar(styles.header.paddingHorizontal);
  const titleWidth =
    width -
    2 * styles.header.paddingHorizontal -
    styles.placeholder.width -
    (onBack ? 24 + 2 * styles.backButton.padding : 0);
  return (
    <View
      style={[
        styles.header,
        {
          backgroundColor: theme.glassLevels[2].fill,
          borderBottomColor: theme.colors.border,
        },
        fullWidthBar,
      ]}
    >
      {onBack && (
        <TouchableOpacity
          style={[
            styles.backButton,
            {
              backgroundColor: theme.glassLevels[1].fill,
              borderRadius: theme.borderRadius.pill,
            },
          ]}
          hitSlop={4}
          onPress={onBack}
          accessibilityRole="button"
          accessibilityLabel={backLabel}
          testID={backTestID}
        >
          <Ionicons
            name="arrow-back"
            size={24}
            color={theme.colors.primaryDark}
          />
        </TouchableOpacity>
      )}
      <Text
        style={[
          fit ? [styles.headerTitle, styles.shrinkTitle] : styles.headerTitle,
          { color: theme.colors.text },
        ]}
        maxFontSizeMultiplier={
          fit
            ? wordFitMultiplier(title, styles.headerTitle.fontSize, titleWidth)
            : undefined
        }
      >
        {title}
      </Text>
      <View style={styles.placeholder} />
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 15,
    borderBottomWidth: 1,
  },
  backButton: {
    padding: 8,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '600',
  },
  shrinkTitle: {
    flexShrink: 1,
  },
  placeholder: {
    width: 40,
  },
});
