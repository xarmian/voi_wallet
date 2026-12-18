import { GlassSurface } from '@/components/common/GlassSurface';
import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  useWindowDimensions,
  type LayoutChangeEvent,
  type TextLayoutEvent,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useSecureScreen } from '@/hooks/useSecureScreen';
import { Theme } from '@/constants/themes';

// One column is the last step: a full-width cell fits any word at any text size.
const gridWidths = { 4: '23%', 3: '31%', 2: '48%', 1: '100%' } as const;

type GridColumns = keyof typeof gridWidths;

// Keyed by layout only: the phrase stays out of component state.
type GridState = { key: string; columns: GridColumns };

interface MnemonicDisplayProps {
  mnemonic: string;
  isBlurred?: boolean;
  onToggleReveal?: () => void;
  showRevealButton?: boolean;
  showCopyButton?: boolean;
  onCopy?: () => void;
  hasCopied?: boolean;
  layout?: 'compact' | 'grid';
}

export default function MnemonicDisplay({
  mnemonic,
  isBlurred = false,
  onToggleReveal,
  showRevealButton = false,
  showCopyButton = false,
  onCopy,
  hasCopied = false,
  layout = 'compact',
}: MnemonicDisplayProps) {
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);

  // Component-level guard: this is the leaf that actually renders the mnemonic
  // words, so guarding here blocks screenshots/recordings on ANY host screen.
  // Idempotent with a host-level guard (each uses a unique key).
  useSecureScreen();

  const mnemonicWords = mnemonic.split(' ');
  const { fontScale } = useWindowDimensions();
  const [gridWidth, setGridWidth] = React.useState(0);
  const gridKey = layout === 'grid' ? `${gridWidth}:${fontScale}` : '';
  const [grid, setGrid] = React.useState<GridState>({
    key: gridKey,
    columns: 4,
  });
  const columns = grid.key === gridKey ? grid.columns : 4;

  // Discard the old fit even if the grid later returns to its previous width.
  if (grid.key !== gridKey) {
    setGrid({ key: gridKey, columns: 4 });
  }

  function measureGrid(event: LayoutChangeEvent) {
    setGridWidth(event.nativeEvent.layout.width);
  }

  function measureWord(event: TextLayoutEvent) {
    if (event.nativeEvent.lines.length <= 1 || columns === 1) return;

    // Several words can report wrapping before the next render.
    setGrid((current) =>
      current.key === gridKey && current.columns === columns
        ? { key: gridKey, columns: (columns - 1) as GridColumns }
        : current
    );
  }

  return (
    <View style={styles.container}>
      {showRevealButton && (
        <View style={styles.header}>
          <Text style={styles.title}>Your 25-Word Recovery Phrase</Text>
          <TouchableOpacity
            style={styles.revealButton}
            onPress={onToggleReveal}
          >
            <Ionicons
              name={isBlurred ? 'eye-off' : 'eye'}
              size={20}
              color={theme.colors.primaryDark}
            />
            <Text style={styles.revealButtonText}>
              {isBlurred ? 'Reveal' : 'Hide'}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      <GlassSurface level={2} style={styles.mnemonicContainer}>
        <View
          testID={layout === 'grid' ? 'mnemonic-grid' : undefined}
          onLayout={layout === 'grid' ? measureGrid : undefined}
          // Hidden words stay out of the accessibility tree until revealed.
          accessibilityElementsHidden={isBlurred}
          importantForAccessibility={isBlurred ? 'no-hide-descendants' : 'auto'}
          style={[
            layout === 'grid'
              ? styles.mnemonicGridLayout
              : styles.mnemonicCompactLayout,
            isBlurred && styles.blurred,
          ]}
        >
          {mnemonicWords.map((word, index) => (
            <View
              key={index}
              testID={
                layout === 'grid' ? `mnemonic-word-cell-${index}` : undefined
              }
              style={[
                styles.wordContainer,
                layout === 'grid'
                  ? [styles.wordContainerGrid, { width: gridWidths[columns] }]
                  : styles.wordContainerCompact,
              ]}
            >
              <Text
                style={[
                  styles.wordNumber,
                  layout === 'grid'
                    ? styles.wordNumberGrid
                    : styles.wordNumberCompact,
                ]}
              >
                {index + 1}
              </Text>
              <Text
                // Native text skips repeat reports for identical line metrics.
                key={layout === 'grid' ? `${gridKey}:${columns}` : undefined}
                onTextLayout={layout === 'grid' ? measureWord : undefined}
                style={[
                  styles.word,
                  layout === 'grid' ? styles.wordGrid : styles.wordCompact,
                ]}
              >
                {word}
              </Text>
            </View>
          ))}
        </View>

        {isBlurred && (
          <View style={styles.blurOverlay}>
            <Ionicons name="eye-off" size={48} color={theme.colors.textMuted} />
            <Text style={styles.blurText}>
              {showRevealButton
                ? 'Tap "Reveal" to show your recovery phrase'
                : 'Recovery phrase hidden for security'}
            </Text>
          </View>
        )}
      </GlassSurface>

      {showCopyButton && !isBlurred && (
        <TouchableOpacity
          style={[styles.copyButton, hasCopied && styles.copiedButton]}
          onPress={onCopy}
        >
          <Ionicons
            name={hasCopied ? 'checkmark' : 'copy'}
            size={20}
            color={hasCopied ? theme.colors.onSuccess : theme.colors.buttonText}
          />
          <Text
            style={[
              styles.copyButtonText,
              hasCopied && styles.copiedButtonText,
            ]}
          >
            {hasCopied ? 'Copied!' : 'Copy to Clipboard'}
          </Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      width: '100%',
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: theme.spacing.md,
      paddingHorizontal: theme.spacing.xs,
    },
    title: {
      flex: 1,
      marginRight: theme.spacing.sm,
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
    },
    revealButton: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: 6,
      backgroundColor: theme.colors.primaryLight,
      borderRadius: theme.borderRadius.md,
    },
    revealButtonText: {
      marginLeft: 6,
      fontSize: 14,
      color: theme.colors.primaryDark,
      fontWeight: '500',
    },
    mnemonicContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.md,
      position: 'relative',
    },
    mnemonicCompactLayout: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
    },
    mnemonicGridLayout: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
    },
    blurred: {
      opacity: 0.3,
    },
    wordContainer: {
      backgroundColor: theme.colors.primaryLight,
      borderRadius: theme.borderRadius.md,
      marginBottom: theme.spacing.sm,
    },
    wordContainerCompact: {
      width: '48%',
      flexDirection: 'row',
      alignItems: 'center',
      padding: theme.spacing.sm,
    },
    wordContainerGrid: {
      padding: theme.spacing.sm,
      alignItems: 'center',
    },
    wordNumber: {
      color: theme.colors.textSecondary,
      fontWeight: '500',
    },
    wordNumberCompact: {
      fontSize: 12,
      marginRight: theme.spacing.sm,
      minWidth: 20,
    },
    wordNumberGrid: {
      fontSize: 10,
      marginBottom: 2,
    },
    word: {
      color: theme.colors.text,
      fontWeight: '600',
    },
    wordCompact: {
      fontSize: 16,
    },
    wordGrid: {
      fontSize: 12,
      textAlign: 'center',
      fontFamily: 'monospace',
    },
    blurOverlay: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      // Opaque: a translucent cover lets the words show through.
      backgroundColor: theme.colors.card,
      justifyContent: 'center',
      alignItems: 'center',
      borderRadius: theme.borderRadius.xl,
    },
    blurText: {
      marginTop: theme.spacing.sm,
      fontSize: 16,
      color: theme.colors.textMuted,
      textAlign: 'center',
    },
    copyButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.primary,
      paddingVertical: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      marginTop: theme.spacing.md,
    },
    copiedButton: {
      backgroundColor: theme.colors.success,
    },
    copiedButtonText: {
      color: theme.colors.onSuccess,
    },
    copyButtonText: {
      marginLeft: theme.spacing.sm,
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
  });
