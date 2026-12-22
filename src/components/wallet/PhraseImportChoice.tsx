/**
 * PhraseImportChoice: asked when the phrase restore can't tell which account a
 * phrase was used for (neither has activity, or the network couldn't be
 * checked). Nothing is preselected; Cancel goes back to the words.
 */
import { columnStyle } from '@/constants/layout';
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { AppModal } from '@/components/common/AppModal';
import { useTheme } from '@/contexts/ThemeContext';
import type { PhraseImportPlan } from '@/services/wallet/phraseResolve';
import {
  PHRASE_ASK_COULD_NOT_CHECK_COPY,
  PHRASE_ASK_NO_ACTIVITY_COPY,
} from '@/services/secure/falcon/postQuantum';

const OPTIONS: { plan: PhraseImportPlan; title: string; detail: string }[] = [
  {
    plan: 'standard',
    title: 'Standard account',
    detail: 'The account other wallets restore from this phrase.',
  },
  {
    plan: 'post-quantum',
    title: 'Post-quantum account',
    detail: 'The account that signs with a post-quantum (Falcon) key.',
  },
  {
    plan: 'both',
    title: 'Both accounts',
    detail: 'Add both; each shows its own balance.',
  },
];

interface Props {
  visible: boolean;
  couldNotCheck: boolean;
  onChoose: (plan: PhraseImportPlan) => void;
  onCancel: () => void;
}

export default function PhraseImportChoice({
  visible,
  couldNotCheck,
  onChoose,
  onCancel,
}: Props) {
  const { theme } = useTheme();
  return (
    <AppModal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onCancel}
    >
      <View
        style={[styles.backdrop, { backgroundColor: theme.colors.overlay }]}
      >
        <View
          style={[
            styles.card,
            {
              backgroundColor: theme.glassLevels[3].fill,
              borderColor: theme.glassLevels[3].border,
              borderRadius: theme.borderRadius.xxl,
              padding: theme.spacing.lg,
            },
          ]}
        >
          <Text style={[styles.title, { color: theme.colors.text }]}>
            Which account do you want to add?
          </Text>
          <Text style={[styles.body, { color: theme.colors.textSecondary }]}>
            {couldNotCheck
              ? PHRASE_ASK_COULD_NOT_CHECK_COPY
              : PHRASE_ASK_NO_ACTIVITY_COPY}
          </Text>
          {OPTIONS.map((option) => (
            <TouchableOpacity
              key={option.plan}
              style={[
                styles.option,
                {
                  borderColor: theme.colors.border,
                  borderRadius: theme.borderRadius.lg,
                  backgroundColor: theme.glassLevels[1].fill,
                },
              ]}
              onPress={() => onChoose(option.plan)}
              accessibilityRole="button"
              accessibilityLabel={option.title}
              accessibilityState={{ selected: false }}
            >
              <Text style={[styles.optionTitle, { color: theme.colors.text }]}>
                {option.title}
              </Text>
              <Text
                style={[
                  styles.optionDetail,
                  { color: theme.colors.textSecondary },
                ]}
              >
                {option.detail}
              </Text>
            </TouchableOpacity>
          ))}
          <TouchableOpacity
            style={styles.cancel}
            onPress={onCancel}
            accessibilityRole="button"
            accessibilityLabel="Cancel"
          >
            <Text
              style={[styles.cancelText, { color: theme.colors.primaryDark }]}
            >
              Cancel
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    </AppModal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    ...columnStyle,
    borderWidth: 1,
  },
  title: {
    fontSize: 18,
    fontWeight: '600',
    marginBottom: 8,
  },
  body: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 16,
  },
  option: {
    borderWidth: 1,
    padding: 12,
    marginBottom: 8,
  },
  optionTitle: {
    fontSize: 16,
    fontWeight: '600',
  },
  optionDetail: {
    fontSize: 13,
    marginTop: 2,
  },
  cancel: {
    minHeight: 44,
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: 12,
  },
  cancelText: {
    fontSize: 16,
    fontWeight: '600',
  },
});
