import React, { useState } from 'react';
import { PublicAddressQR } from '@/components/common/PublicAddressQR';
import * as Clipboard from 'expo-clipboard';
import { Alert, Text, View, TouchableOpacity, StyleSheet } from 'react-native';
import { GlassButton } from '@/components/common/GlassButton';
import AccountAvatar from '@/components/account/AccountAvatar';
import { Ionicons } from '@/components/common/Ionicons';
import { BlurredContainer } from '@/components/common/BlurredContainer';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import type { Theme } from '@/constants/themes';
import type { GroupRow, GroupInvite } from '@/store/groupsStore';
import { GroupAvatar } from './GroupAvatar';

interface Props {
  data: GroupRow | GroupInvite;
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  address: string;
  name: (a: string) => string;
  status: (a: string) => string | undefined;
  onPress?: (a: string) => void;
  notice?: (account: string) => React.ReactNode;
  children?: React.ReactNode;
}
export function GroupDetails({
  data,
  title,
  subtitle,
  actions,
  address,
  name,
  status,
  onPress,
  notice,
  children,
}: Props) {
  const styles = useThemedStyles(groupStyles);
  const { theme } = useTheme();
  return (
    <>
      <View style={styles.heading}>
        <GroupAvatar address={data.group} size={64} />
        <Text style={styles.title} accessibilityRole="header">
          {title}
        </Text>
        {actions}
        {data.members && (
          <Text style={styles.center}>
            {data.threshold} of {data.members.length} people must approve
          </Text>
        )}
        {subtitle && <Text style={styles.muted}>{subtitle}</Text>}
      </View>
      {children}
      {data.members && (
        <BlurredContainer
          style={styles.card}
          borderRadius={theme.borderRadius.lg}
        >
          {data.members.map(({ account }) => {
            const own = address === account;
            const detail = status(account);
            const row = (
              <>
                <AccountAvatar
                  address={account}
                  size={40}
                  useEnvoiAvatar={false}
                  showRekeyIndicator={false}
                  showActiveIndicator={false}
                />
                <View style={styles.expand}>
                  <Text style={styles.name}>{name(account)}</Text>
                  {own && <Text style={styles.you}>You</Text>}
                  {detail && <Text style={styles.detail}>{detail}</Text>}
                </View>
              </>
            );
            return (
              <View key={account}>
                {onPress && !own ? (
                  <TouchableOpacity
                    style={styles.row}
                    accessibilityRole="button"
                    accessibilityLabel={[
                      name(account),
                      own ? 'You' : '',
                      detail,
                    ]
                      .filter(Boolean)
                      .join(', ')}
                    onPress={() => onPress(account)}
                  >
                    {row}
                    <Ionicons
                      name="chevron-forward"
                      size={20}
                      color={theme.colors.textMuted}
                    />
                  </TouchableOpacity>
                ) : (
                  <View style={styles.row}>{row}</View>
                )}
                {notice?.(account)}
              </View>
            );
          })}
        </BlurredContainer>
      )}
    </>
  );
}
export const groupStyles = (theme: Theme) =>
  StyleSheet.create({
    content: {
      padding: theme.spacing.md,
      paddingBottom: theme.spacing.xxl,
      gap: theme.spacing.md,
    },
    recipients: { maxHeight: 240 },
    input: {
      ...theme.typography.body,
      color: theme.colors.text,
      borderRadius: theme.borderRadius.md,
      borderWidth: 1,
      borderColor: theme.colors.border,
      padding: theme.spacing.md,
      minHeight: 48,
    },
    heading: {
      alignItems: 'center',
      gap: theme.spacing.sm,
      paddingVertical: theme.spacing.sm,
    },
    title: {
      ...theme.typography.heading3,
      color: theme.colors.text,
      textAlign: 'center',
    },
    center: {
      ...theme.typography.bodySmall,
      color: theme.colors.text,
      textAlign: 'center',
    },
    muted: {
      ...theme.typography.bodySmall,
      color: theme.colors.textMuted,
      textAlign: 'center',
    },
    warning: {
      ...theme.typography.bodySmall,
      color: theme.colors.text,
      backgroundColor: theme.colors.warningLight,
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.md,
    },
    card: {
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.xs,
    },
    row: {
      flexDirection: 'row',
      gap: theme.spacing.md,
      alignItems: 'center',
      minHeight: 52,
      paddingVertical: theme.spacing.sm,
    },
    expand: { flex: 1 },
    name: {
      ...theme.typography.body,
      color: theme.colors.text,
      fontWeight: '600',
    },
    you: {
      ...theme.typography.caption,
      color: theme.colors.text,
      fontWeight: '700',
    },
    detail: { ...theme.typography.bodySmall, color: theme.colors.textMuted },
    joinCost: {
      ...theme.typography.bodySmall,
      color: theme.colors.text,
      flexGrow: 1,
      flexBasis: 190,
    },
    stackedActions: { alignSelf: 'stretch', gap: theme.spacing.sm },
    actions: {
      gap: theme.spacing.md,
      flexDirection: 'row',
      alignItems: 'flex-end',
      flexWrap: 'wrap',
      justifyContent: 'center',
    },
    block: { minHeight: 44, justifyContent: 'center' },
    danger: {
      ...theme.typography.body,
      color: theme.colors.error,
      fontWeight: '600',
      textAlign: 'center',
    },
  });

export function GroupAddress({ group }: { group: string }) {
  const styles = useThemedStyles(groupStyles);
  const [show, setShow] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <View style={styles.heading}>
      <Text style={styles.muted}>Group address</Text>
      <Text selectable style={styles.center}>
        {group}
      </Text>
      <View style={styles.actions}>
        <GlassButton
          label={copied ? 'Copied' : 'Copy'}
          variant="secondary"
          onPress={() =>
            void Clipboard.setStringAsync(group).then(setCopied, () =>
              Alert.alert("Couldn't copy the address.")
            )
          }
        />
        <GlassButton
          label={show ? 'Hide QR' : 'Show QR'}
          variant="secondary"
          onPress={() => setShow(!show)}
        />
      </View>
      {show && <PublicAddressQR address={group} />}
    </View>
  );
}
