import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';
import {
  FIT_ONE_LINE,
  useEnlargedText,
  wordFitMultiplier,
} from '@/hooks/useEnlargedText';
import { useAddressLabel } from '@/hooks/useAddressLabel';
import {
  addressAccessibilityLabel,
  labelText,
  type AddressLabel,
} from '@/utils/friendLabel';

interface Props {
  address: string;
  variant: 'title' | 'row';
  showAddress?: boolean;
  // A picker or list can already have a specific row, including a legacy duplicate.
  label?: AddressLabel;
  textWidth?: number;
  /** The enclosing button announces the complete label. */
  embedded?: boolean;
}

export function AddressName(props: Props) {
  if (props.label) return <NameLines {...props} label={props.label} />;
  return <SavedName {...props} />;
}

function SavedName(props: Props) {
  const label = useAddressLabel(props.address);
  return <NameLines {...props} label={label} />;
}

function NameLines({
  label,
  variant,
  showAddress = true,
  textWidth,
  embedded,
}: Props & { label: AddressLabel }) {
  const { theme } = useTheme();
  const enlarged = useEnlargedText();
  const nickname = label.kind === 'nickname';
  const text = labelText(label);
  const size = variant === 'title' ? 20 : 16;
  return (
    <View
      accessible={!embedded}
      accessibilityLabel={
        embedded ? undefined : addressAccessibilityLabel(label)
      }
      style={styles.container}
    >
      <View style={[styles.line, { gap: theme.spacing.xs }]}>
        {nickname && (
          <Ionicons
            name="pricetag-outline"
            size={size}
            color={theme.colors.textSecondary}
          />
        )}
        <Text
          style={[styles.name, { fontSize: size, color: theme.colors.text }]}
          maxFontSizeMultiplier={
            enlarged && textWidth
              ? wordFitMultiplier(
                  text,
                  size,
                  textWidth - (nickname ? size + theme.spacing.xs : 0)
                )
              : undefined
          }
        >
          {text}
        </Text>
      </View>
      {showAddress && label.kind !== 'address' && (
        <Text
          style={[
            theme.typography.caption,
            { color: theme.colors.textMuted, marginTop: theme.spacing.xs },
          ]}
          {...(enlarged && !nickname && FIT_ONE_LINE)}
        >
          {nickname && label.envoiName ? label.envoiName + ' · ' : ''}
          {label.short}
        </Text>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  container: { flexShrink: 1 },
  line: { flexDirection: 'row', alignItems: 'center' },
  name: { flexShrink: 1, fontWeight: '600' },
});
