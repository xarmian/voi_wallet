import { columnStyle } from '@/constants/layout';
import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  TouchableWithoutFeedback,
  useWindowDimensions,
} from 'react-native';
import { AppModal } from '@/components/common/AppModal';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { GlassSurface } from '@/components/common/GlassSurface';
import { ChromeGlass } from '@/components/common/ChromeGlass';

interface MessagingInfoModalProps {
  visible: boolean;
  group?: boolean;
  onClose: () => void;
}

interface InfoItemProps {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  description: string;
  iconColor?: string;
}

function InfoItem({ icon, title, description, iconColor }: InfoItemProps) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();

  return (
    <GlassSurface level={2} style={styles.infoItem}>
      <View
        style={[
          styles.iconContainer,
          { backgroundColor: (iconColor || theme.colors.primary) + '20' },
        ]}
      >
        <Ionicons
          name={icon}
          size={20}
          color={iconColor || theme.colors.primary}
        />
      </View>
      <View style={styles.infoContent}>
        <Text style={styles.infoTitle}>{title}</Text>
        <Text style={styles.infoDescription}>{description}</Text>
      </View>
    </GlassSurface>
  );
}

export default function MessagingInfoModal({
  visible,
  group = false,
  onClose,
}: MessagingInfoModalProps) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();

  // Keep both dismissal controls outside the scrolling cards on short screens.
  const { height } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const maxHeight = height - top - bottom - 4 * theme.spacing.lg;

  return (
    <AppModal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      onLink={onClose}
    >
      <View style={styles.overlay}>
        {/* Behind the sheet, not around it, so that a touch or a scroll on the
            sheet doesn't close it. */}
        <TouchableWithoutFeedback
          onPress={onClose}
          accessible={false}
          testID="messaging-info-backdrop"
        >
          <View style={StyleSheet.absoluteFill} />
        </TouchableWithoutFeedback>
        <ChromeGlass
          level={3}
          solidWithoutBlur
          style={[styles.modal, { paddingBottom: bottom + theme.spacing.lg }]}
        >
          <View accessibilityViewIsModal style={{ maxHeight }}>
            <View style={styles.grabber} />
            {/* Header */}
            <View style={styles.header}>
              <Text accessibilityRole="header" style={styles.title}>
                How Messaging Works
              </Text>
              <TouchableOpacity
                onPress={onClose}
                style={styles.closeButton}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Close"
              >
                <Ionicons name="close" size={24} color={theme.colors.text} />
              </TouchableOpacity>
            </View>

            {/* Info Items */}
            <ScrollView contentContainerStyle={styles.content}>
              <InfoItem
                icon="lock-closed"
                title="End-to-End Encrypted"
                description={
                  group
                    ? 'Messages are encrypted before being sent.'
                    : 'Messages are encrypted before being sent. Only you and the recipient can read them.'
                }
                iconColor={theme.colors.success}
              />

              {group && (
                <InfoItem
                  icon="people-outline"
                  title="Groups"
                  description="Everyone invited to a group can read it from the start. Who is in a group, and when people write, is visible on the blockchain."
                />
              )}
              <InfoItem
                icon="cube-outline"
                title="Blockchain Powered"
                description="Each message is a transaction on the Voi blockchain. Messages are permanent and cannot be deleted."
              />

              <InfoItem
                icon="wallet-outline"
                title="Network Fee"
                description="Each message costs a small network fee, shown above the message box. Post-quantum accounts pay three times as much."
                iconColor={theme.colors.warning}
              />

              <InfoItem
                icon="eye-off-outline"
                title="Metadata is Visible"
                description="While message content is encrypted, sender/receiver addresses and timestamps are visible on-chain."
                iconColor={theme.colors.textMuted}
              />

              <InfoItem
                icon="phone-portrait-outline"
                title="Keep Every Device Updated"
                description="All of your devices need the updated app to read new messages."
              />

              <InfoItem
                icon="warning-outline"
                title="If Your Recovery Phrase Leaked"
                description="Upgrading to post-quantum doesn't protect chat if your recovery phrase leaked."
                iconColor={theme.colors.warning}
              />

              <InfoItem
                icon="shield-outline"
                title="Not Yet Post-Quantum"
                description="Chat encryption itself is not post-quantum yet."
                iconColor={theme.colors.textMuted}
              />
            </ScrollView>

            {/* Footer */}
            <TouchableOpacity
              style={[
                styles.doneButton,
                { backgroundColor: theme.colors.primary },
              ]}
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Got it"
              activeOpacity={0.8}
            >
              <Text style={styles.doneButtonText}>Got it</Text>
            </TouchableOpacity>
          </View>
        </ChromeGlass>
      </View>
    </AppModal>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: theme.colors.overlay,
      justifyContent: 'flex-end',
    },
    modal: {
      ...columnStyle,
      borderTopLeftRadius: theme.borderRadius.xxl,
      borderTopRightRadius: theme.borderRadius.xxl,
      paddingHorizontal: 20,
      paddingTop: 9,
      overflow: 'hidden',
    },
    grabber: {
      width: 38,
      height: 5,
      borderRadius: 12,
      opacity: 0.45,
      backgroundColor: theme.colors.textMuted,
      alignSelf: 'center',
      marginBottom: 9,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: theme.spacing.lg,
    },
    title: {
      flex: 1,
      fontSize: 24,
      fontWeight: '700',
      color: theme.colors.text,
    },
    closeButton: {
      height: 44,
      width: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.borderRadius.pill,
      backgroundColor: theme.glassLevels[1].fill,
      borderColor: theme.glassLevels[1].border,
      borderWidth: 1,
    },
    content: {
      gap: theme.spacing.md,
    },
    infoItem: {
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.spacing.md,
    },
    iconContainer: {
      width: 40,
      height: 40,
      borderRadius: 12,
      justifyContent: 'center',
      alignItems: 'center',
    },
    infoContent: {
      flex: 1,
    },
    infoTitle: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 2,
    },
    infoDescription: {
      fontSize: 13,
      color: theme.colors.textMuted,
      lineHeight: 18,
    },
    doneButton: {
      minHeight: 44,
      marginTop: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      alignItems: 'center',
    },
    doneButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
  });
