import {
  TabBarForm,
  useTabBarLayout,
} from '@/components/navigation/TabBarInsets';
/**
 * Notification Settings Screen
 *
 * Allows users to configure push notification preferences for their wallet accounts.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Alert,
  ActivityIndicator,
  TextInput,
  AppState,
  Linking,
  TouchableOpacity,
} from 'react-native';
import { ThemedSwitch } from '@/components/common/ThemedSwitch';
import WholeWordText from '@/components/common/WholeWordText';
import { GlassSurface } from '@/components/common/GlassSurface';
import { GlassBanner } from '@/components/common/GlassBanner';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { useOwnKeyAccounts } from '@/hooks/useOwnKeyAccounts';
import { useMessagingSigner } from '@/screens/social/useMessagingSigner';
import { Theme } from '@/constants/themes';
import { GlassCard } from '@/components/common/GlassCard';
import { NFTBackground } from '@/components/common/NFTBackground';
import UniversalHeader from '@/components/common/UniversalHeader';
import AccountListModal from '@/components/account/AccountListModal';
import { useActiveAccount, useAccounts } from '@/store/walletStore';
import { AccountMetadata, AccountType } from '@/types/wallet';
import {
  notificationService,
  NotificationPreferences,
  DEFAULT_NOTIFICATION_PREFERENCES,
  hasAnyNotificationOn,
  voiToMicroVoi,
  microVoiToVoi,
} from '@/services/notifications';
import { isSupabaseConfigured } from '@/services/supabase';
import { refreshGroupSubscriptions } from '@/services/notifications/groupSubscriptions';
import { probeMessagesDefault } from '@/services/notifications/messageDefault';

interface SettingToggleProps {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  description?: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
}

function SettingToggle({
  icon,
  label,
  description,
  value,
  onValueChange,
  disabled = false,
}: SettingToggleProps) {
  const { theme } = useTheme();
  const themeColors = useThemeColors();

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: theme.spacing.md,
        paddingHorizontal: theme.spacing.md,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.border,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <View
        style={{
          width: 32,
          height: 32,
          borderRadius: theme.borderRadius.sm,
          backgroundColor: theme.colors.primaryLight,
          alignItems: 'center',
          justifyContent: 'center',
          marginRight: theme.spacing.md,
        }}
      >
        <Ionicons name={icon} size={18} color={theme.colors.primaryDark} />
      </View>
      <View style={{ flex: 1 }}>
        <WholeWordText
          style={{
            ...theme.typography.body,
            fontWeight: '600',
            color: themeColors.text,
          }}
        >
          {label}
        </WholeWordText>
        {description && (
          <WholeWordText
            style={{
              ...theme.typography.bodySmall,
              color: themeColors.textSecondary,
              marginTop: 2,
            }}
          >
            {description}
          </WholeWordText>
        )}
      </View>
      <ThemedSwitch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        hitSlop={{ top: 7, bottom: 7, left: 4, right: 4 }}
      />
    </View>
  );
}
interface NumberInputSettingProps {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  description?: string;
  value: number;
  onValueChange: (value: number) => void;
  suffix?: string;
  disabled?: boolean;
}

function NumberInputSetting({
  icon,
  label,
  description,
  value,
  onValueChange,
  suffix = '',
  disabled = false,
}: NumberInputSettingProps) {
  const { theme } = useTheme();
  const themeColors = useThemeColors();
  const [localValue, setLocalValue] = useState(value.toString());

  // Mirror the prop into the editable field whenever it changes, by adjusting
  // state during render off the tracked previous value — the React-canonical
  // replacement for the old mirror-in-effect. Syncs at the same logical moment
  // (value prop change) without the extra post-paint render pass; the field
  // stays user-editable (handleChangeText) between prop changes.
  const [prevValue, setPrevValue] = useState(value);
  if (value !== prevValue) {
    setPrevValue(value);
    setLocalValue(value.toString());
  }

  const handleChangeText = (text: string) => {
    // Only allow numbers
    const numericText = text.replace(/[^0-9]/g, '');
    setLocalValue(numericText);
  };

  const handleEndEditing = () => {
    const numValue = parseInt(localValue, 10) || 0;
    setLocalValue(numValue.toString());
    if (numValue !== value) {
      onValueChange(numValue);
    }
  };

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: theme.spacing.md,
        paddingHorizontal: theme.spacing.md,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.border,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <View
        style={{
          width: 32,
          height: 32,
          borderRadius: theme.borderRadius.sm,
          backgroundColor: theme.colors.primaryLight,
          alignItems: 'center',
          justifyContent: 'center',
          marginRight: theme.spacing.md,
        }}
      >
        <Ionicons name={icon} size={18} color={theme.colors.primaryDark} />
      </View>
      <View style={{ flex: 1 }}>
        <Text
          style={{
            ...theme.typography.body,
            fontWeight: '600',
            color: themeColors.text,
          }}
        >
          {label}
        </Text>
        {description && (
          <Text
            style={{
              ...theme.typography.bodySmall,
              color: themeColors.textSecondary,
              marginTop: 2,
            }}
          >
            {description}
          </Text>
        )}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <TextInput
          style={{
            minWidth: 60,
            minHeight: 44,
            paddingHorizontal: theme.spacing.sm,
            paddingVertical: theme.spacing.xs,
            borderRadius: theme.borderRadius.sm,
            backgroundColor: theme.colors.glassBackground,
            borderWidth: 1,
            borderColor: theme.colors.glassBorder,
            color: themeColors.text,
            fontSize: theme.typography.body.fontSize,
            textAlign: 'right',
          }}
          value={localValue}
          onChangeText={handleChangeText}
          onEndEditing={handleEndEditing}
          onBlur={handleEndEditing}
          keyboardType="numeric"
          editable={!disabled}
          selectTextOnFocus
        />
        {suffix && (
          <Text
            style={{
              marginLeft: theme.spacing.xs,
              fontSize: theme.typography.body.fontSize,
              color: themeColors.textSecondary,
            }}
          >
            {suffix}
          </Text>
        )}
      </View>
    </View>
  );
}

function SectionHeader({
  title,
  icon,
}: {
  title: string;
  icon: keyof typeof Ionicons.glyphMap;
}) {
  const { theme } = useTheme();
  const themeColors = useThemeColors();

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: theme.spacing.md,
        paddingVertical: theme.spacing.sm,
        backgroundColor: theme.colors.surfacePressed,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.border,
      }}
    >
      <Ionicons
        name={icon}
        size={16}
        color={theme.colors.primaryDark}
        style={{ marginRight: theme.spacing.sm }}
      />
      <Text
        style={{
          fontSize: theme.typography.caption.fontSize,
          fontWeight: '600',
          color: themeColors.textSecondary,
          textTransform: 'uppercase',
          letterSpacing: 0.5,
        }}
      >
        {title}
      </Text>
    </View>
  );
}

export default function NotificationSettingsScreen() {
  const tabBar = useTabBarLayout();
  const navigation = useNavigation();
  const { theme } = useTheme();
  const themeColors = useThemeColors();
  const { scrollY, onScroll } = useHeaderFrost();
  const styles = useThemedStyles(createStyles);
  const activeAccount = useActiveAccount();
  const accounts = useAccounts();

  // Track which account's preferences we're viewing/editing
  // This is separate from the global active account - we don't change the active account here
  const [selectedAccount, setSelectedAccount] =
    useState<AccountMetadata | null>(null);
  const [isAccountModalVisible, setIsAccountModalVisible] = useState(false);

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [permissionGranted, setPermissionGranted] = useState(false);
  // The stored row for the selected account (TASK-603). 'unknown' means the
  // read failed, so the master switch is disabled rather than writing over
  // state we could not read.
  const [subscription, setSubscription] = useState<
    'unknown' | 'absent' | 'present'
  >('unknown');
  // Not granted and the system will not ask again: only the device settings
  // can turn notifications on (TASK-565).
  const [blockedInDeviceSettings, setBlockedInDeviceSettings] = useState(false);
  // Permission reads can resolve out of order; only the newest sets the notice.
  const permissionReadSeq = useRef(0);
  // Loads can resolve out of order after a quick account change; only the
  // newest applies its results.
  const loadSeq = useRef(0);
  // The address selected now, for a write that finishes after a change.
  const selectedAddress = useRef<string | undefined>(undefined);
  // Preference writes in flight, and whether a Disable is writing the off row.
  const preferenceWrites = useRef(new Set<Promise<boolean>>());
  const disabling = useRef(false);
  const [preferences, setPreferences] = useState<NotificationPreferences>(
    DEFAULT_NOTIFICATION_PREFERENCES
  );

  // On only with permission AND a stored row with something on. A row with
  // every flag off is the account's opt-out.
  const notificationsEnabled =
    permissionGranted &&
    subscription === 'present' &&
    hasAnyNotificationOn(preferences);

  // Check if Supabase is configured
  const isConfigured = isSupabaseConfigured();

  // Messages are read with the account's own key, or with the one that signs
  // for it on the messaging network. Undefined until that is known: no note
  // yet, and New Messages can't be turned on.
  const ownKeyAccounts = useOwnKeyAccounts(accounts);
  const holdsOwnKey = ownKeyAccounts?.some(
    (account) => account.id === selectedAccount?.id
  );
  const signer = useMessagingSigner(
    holdsOwnKey === false ? selectedAccount : null
  );
  const canReadMessages =
    holdsOwnKey || signer.canUseMessaging
      ? true
      : signer.status === 'loaded'
        ? false
        : undefined;
  // With no stored row the preferences are the general defaults, which have
  // messages on; not every account gets that default (probeMessagesDefault).
  const messagesOn =
    preferences.messages &&
    (subscription === 'present' ||
      holdsOwnKey !== false ||
      selectedAccount?.type === AccountType.FALCON);

  // Initialize the selected account to the active account, at render time — the
  // React-canonical replacement for the old init-in-effect. The guard is
  // self-limiting (once selectedAccount is set, !selectedAccount is false), so
  // this settles in one pass without the extra post-paint render the effect
  // incurred; the account stays user-changeable via the picker afterwards.
  if (!selectedAccount && activeAccount) {
    setSelectedAccount(activeAccount);
  }

  // Reload preferences when the selected account's address changes. Keyed on
  // selectedAccount?.address — the content-stable slice that scopes the prefs.
  // loadPreferences (a plain render-scope function) and the full selectedAccount
  // object are intentionally omitted: loadPreferences reads selectedAccount fresh
  // at call time, so listing either would only add identity-churn re-runs. This
  // display is read-only and the writes read the address fresh.
  useEffect(() => {
    selectedAddress.current = selectedAccount?.address;
    if (selectedAccount) {
      loadPreferences();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on selectedAccount?.address; loadPreferences and the full selectedAccount object are read at the current commit and omitted on purpose to avoid identity-churn re-runs.
  }, [selectedAccount?.address]);

  const loadPreferences = async () => {
    if (!selectedAccount || !isConfigured) {
      setIsLoading(false);
      return;
    }

    const load = ++loadSeq.current;
    setIsLoading(true);
    try {
      // Check if notifications are enabled
      const seq = ++permissionReadSeq.current;
      const { status, canAskAgain } =
        await notificationService.getPermissionState();
      if (load !== loadSeq.current) return;
      if (seq === permissionReadSeq.current) {
        setPermissionGranted(status === 'granted');
        setBlockedInDeviceSettings(
          status !== 'granted' && canAskAgain === false
        );
      }

      // Load the stored subscription for the selected account
      const result = await notificationService.getSubscription(
        selectedAccount.address
      );
      if (load !== loadSeq.current) return;
      if (result.state === 'present') {
        setSubscription('present');
        setPreferences(result.preferences);
      } else if (result.state === 'absent') {
        // Account not yet subscribed - use defaults
        setSubscription('absent');
        setPreferences(DEFAULT_NOTIFICATION_PREFERENCES);
      } else {
        // Read failed: keep the switch disabled until a reselect retries.
        setSubscription('unknown');
      }
    } catch (error) {
      console.error('Failed to load notification preferences:', error);
      // A thrown read leaves the previous account's state behind; disable the
      // switch rather than write it to this account.
      if (load === loadSeq.current) setSubscription('unknown');
    } finally {
      if (load === loadSeq.current) setIsLoading(false);
    }
  };

  // Show a finished write only on the account it was for. If that account was
  // left and reselected, its reload may have read the row before the write,
  // so read it again; if another account is selected, leave the screen alone.
  const showWriteResult = (
    address: string,
    load: number,
    apply: () => void
  ) => {
    if (load === loadSeq.current) {
      apply();
    } else if (selectedAddress.current === address) {
      loadPreferences();
    }
  };

  // Re-read the permission when the app returns to the foreground, so a
  // change made in the device settings updates the notice and the switch.
  useEffect(() => {
    if (!isConfigured) return;
    let active = true;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      const seq = ++permissionReadSeq.current;
      notificationService.getPermissionState().then(
        ({ status, canAskAgain }) => {
          if (!active || seq !== permissionReadSeq.current) return;
          setPermissionGranted(status === 'granted');
          setBlockedInDeviceSettings(
            status !== 'granted' && canAskAgain === false
          );
        },
        (error: unknown) => {
          console.warn('Failed to read notification permission:', error);
        }
      );
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, [isConfigured]);

  const handleEnableNotifications = async () => {
    if (!selectedAccount) return;
    const load = loadSeq.current;

    setIsSaving(true);
    try {
      // Initialize notification service
      await notificationService.initialize();

      // Request permissions and register token
      const token = await notificationService.registerPushToken();

      if (token) {
        // An off or absent row (the opt-out) re-subscribes with the defaults,
        // keeping the current thresholds. A row that is still on (the switch
        // was off only for the permission) keeps the stored choices. The key
        // is checked now: it can come or go after the screen opened.
        const rowIsOn =
          subscription === 'present' && hasAnyNotificationOn(preferences);
        const next: NotificationPreferences = rowIsOn
          ? preferences
          : {
              ...DEFAULT_NOTIFICATION_PREFERENCES,
              messages:
                (await probeMessagesDefault(selectedAccount)) === 'present',
              minVoiAmount: preferences.minVoiAmount,
              minArc200Amount: preferences.minArc200Amount,
              priceAlertThreshold: preferences.priceAlertThreshold,
            };
        const subscribed = await notificationService.subscribeAccount(
          selectedAccount.address,
          next
        );
        if (!subscribed) {
          Alert.alert(
            'Error',
            'Failed to enable notifications. Please try again.'
          );
          return;
        }
        void refreshGroupSubscriptions();
        setPermissionGranted(true);
        showWriteResult(selectedAccount.address, load, () => {
          setSubscription('present');
          setPreferences(next);
        });
        if (selectedAddress.current === selectedAccount.address) {
          Alert.alert(
            'Success',
            'Push notifications have been enabled for this account'
          );
        }
      } else if (
        (await notificationService.getPermissionState()).status !== 'granted'
      ) {
        Alert.alert(
          'Permission Required',
          'Please enable notifications in your device settings to receive push notifications.'
        );
      } else {
        Alert.alert(
          'Error',
          'Failed to enable notifications. Please try again.'
        );
      }
    } catch (error) {
      console.error('Failed to enable notifications:', error);
      Alert.alert('Error', 'Failed to enable notifications. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDisableNotifications = async () => {
    if (!selectedAccount) return;

    Alert.alert(
      'Disable Notifications',
      'Are you sure you want to disable push notifications for this account?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Disable',
          style: 'destructive',
          onPress: async () => {
            const load = loadSeq.current;
            setIsSaving(true);
            // Block new preference writes, and let any in flight land first,
            // so none reaches the server after the off row and turns a type
            // back on.
            disabling.current = true;
            try {
              await Promise.allSettled(Array.from(preferenceWrites.current));
              // Keep the row with every flag off: a deleted row would be
              // re-subscribed with defaults at the next launch (TASK-603).
              const disabled = await notificationService.disableAccount(
                selectedAccount.address,
                preferences
              );
              if (!disabled) {
                Alert.alert('Error', 'Failed to disable notifications.');
                return;
              }
              void refreshGroupSubscriptions();
              showWriteResult(selectedAccount.address, load, () => {
                setPreferences({
                  ...preferences,
                  messages: false,
                  voiPayments: false,
                  blockRewards: false,
                  arc200Transfers: false,
                  arc72Transfers: false,
                  outgoingConfirmations: false,
                  priceAlerts: false,
                });
                setSubscription('present');
              });
            } catch (error) {
              console.error('Failed to disable notifications:', error);
              Alert.alert('Error', 'Failed to disable notifications.');
            } finally {
              disabling.current = false;
              setIsSaving(false);
            }
          },
        },
      ]
    );
  };

  const updatePreference = useCallback(
    async (key: keyof NotificationPreferences, value: boolean | number) => {
      if (!selectedAccount || !notificationsEnabled || disabling.current) {
        return;
      }

      const load = loadSeq.current;
      const newPreferences = { ...preferences, [key]: value };
      setPreferences(newPreferences);

      // Save to server (debounced for sliders)
      const write = notificationService.updatePreferences(
        selectedAccount.address,
        { [key]: value }
      );
      preferenceWrites.current.add(write);
      try {
        const saved = await write;
        if (!saved) throw new Error('Notification preference save failed');
        if (key === 'messages') void refreshGroupSubscriptions();
      } catch (error) {
        console.error('Failed to update preference:', error);
        // Revert on error
        // (preferences loaded since are not this write's to revert).
        if (load === loadSeq.current) setPreferences(preferences);
        Alert.alert(
          'Error',
          "Couldn't save notification setting. Please try again."
        );
      } finally {
        preferenceWrites.current.delete(write);
      }
    },
    [selectedAccount, notificationsEnabled, preferences]
  );

  // Handler for account selection from the modal
  const handleAccountSelect = useCallback(
    (accountId: string) => {
      const account = accounts.find((a) => a.id === accountId);
      if (account) {
        setSelectedAccount(account);
      }
    },
    [accounts]
  );

  if (!isConfigured) {
    return (
      <NFTBackground>
        <SafeAreaView
          style={[styles.container, tabBar.aboveBar]}
          edges={['top']}
        >
          <UniversalHeader
            title="Notifications"
            showBackButton
            onBackPress={() => navigation.goBack()}
            onAccountSelectorPress={() => setIsAccountModalVisible(true)}
          />
          <GlassSurface level={2} style={styles.centerContent}>
            <View style={styles.tile}>
              <Ionicons
                name="notifications-off-outline"
                size={36}
                color={themeColors.primaryDark}
              />
            </View>
            <Text style={styles.unavailableTitle}>
              Notifications Unavailable
            </Text>
            <Text style={styles.unavailableText}>
              Push notifications are not configured for this app. Please contact
              support if you believe this is an error.
            </Text>
          </GlassSurface>
        </SafeAreaView>
      </NFTBackground>
    );
  }

  if (isLoading) {
    return (
      <NFTBackground>
        <SafeAreaView
          style={[styles.container, tabBar.aboveBar]}
          edges={['top']}
        >
          <UniversalHeader
            title="Notifications"
            showBackButton
            onBackPress={() => navigation.goBack()}
            onAccountSelectorPress={() => setIsAccountModalVisible(true)}
          />
          <GlassSurface level={2} style={styles.centerContent}>
            <ActivityIndicator size="large" color={theme.colors.primaryDark} />
            <Text style={styles.loadingText}>Loading preferences...</Text>
          </GlassSurface>
        </SafeAreaView>
      </NFTBackground>
    );
  }

  return (
    <NFTBackground>
      <TabBarForm>
        <UniversalHeader
          scrollY={scrollY}
          title="Notifications"
          showBackButton
          onBackPress={() => navigation.goBack()}
          onAccountSelectorPress={() => setIsAccountModalVisible(true)}
        />
        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          contentContainerStyle={tabBar.content(styles.content)}
          showsVerticalScrollIndicator={false}
        >
          {/* Master Toggle */}
          <GlassCard variant="medium" style={styles.section} padding="none">
            <SectionHeader
              title="Push Notifications"
              icon="notifications-outline"
            />
            <SettingToggle
              icon="notifications"
              label="Enable Push Notifications"
              description="Receive notifications for wallet activity"
              value={notificationsEnabled}
              onValueChange={(value) => {
                if (value) {
                  handleEnableNotifications();
                } else {
                  handleDisableNotifications();
                }
              }}
              disabled={isSaving || subscription === 'unknown'}
            />
            {subscription === 'unknown' && (
              <View style={styles.deviceSettingsNotice}>
                <View style={styles.deviceSettingsNoticeRow}>
                  <Ionicons
                    name="information-circle"
                    size={16}
                    color={theme.colors.warning}
                    style={{ marginRight: theme.spacing.xs }}
                  />
                  <Text style={styles.deviceSettingsNoticeText}>
                    Couldn&apos;t check whether notifications are on for this
                    account.
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={loadPreferences}
                  style={styles.openSettingsButton}
                  accessibilityRole="button"
                  accessibilityLabel="Retry"
                >
                  <Text style={styles.openSettingsButtonText}>Retry</Text>
                </TouchableOpacity>
              </View>
            )}
            {blockedInDeviceSettings && (
              <View style={styles.deviceSettingsNotice}>
                <View style={styles.deviceSettingsNoticeRow}>
                  <Ionicons
                    name="information-circle"
                    size={16}
                    color={theme.colors.warning}
                    style={{ marginRight: theme.spacing.xs }}
                  />
                  <Text style={styles.deviceSettingsNoticeText}>
                    Notifications are off for Voi Wallet in your device
                    settings.
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={() => {
                    Linking.openSettings().catch((error: unknown) => {
                      console.warn('Failed to open device settings:', error);
                      Alert.alert(
                        'Error',
                        'Unable to open your device settings.'
                      );
                    });
                  }}
                  style={styles.openSettingsButton}
                  accessibilityRole="button"
                  accessibilityLabel="Open Settings"
                >
                  <Text style={styles.openSettingsButtonText}>
                    Open Settings
                  </Text>
                </TouchableOpacity>
              </View>
            )}
          </GlassCard>

          {/* Message Notifications */}
          <GlassCard variant="medium" style={styles.section} padding="none">
            <SectionHeader title="Messages" icon="chatbubble-outline" />
            {canReadMessages === false && (
              <View style={styles.watchWarning}>
                <Ionicons
                  name="information-circle"
                  size={16}
                  color={theme.colors.warning}
                  style={{ marginRight: theme.spacing.xs }}
                />
                <Text style={styles.watchWarningText}>
                  {signer.isLedgerBacked || signer.isPostQuantumUnavailable
                    ? "Messaging isn't available for this account"
                    : "The key that signs for this account isn't in this wallet, so its messages can't be read here."}
                </Text>
              </View>
            )}
            <SettingToggle
              icon="mail-outline"
              label="New Messages"
              description="Get notified when you receive encrypted messages"
              value={messagesOn}
              onValueChange={(value) => updatePreference('messages', value)}
              // An older version could store this on for an account that can't
              // read messages; leave it usable so it can be turned off.
              disabled={
                !notificationsEnabled || (!canReadMessages && !messagesOn)
              }
            />
          </GlassCard>

          {/* Transaction Notifications */}
          <GlassCard variant="medium" style={styles.section} padding="none">
            <SectionHeader
              title="Transactions"
              icon="swap-horizontal-outline"
            />
            <SettingToggle
              icon="arrow-down-outline"
              label="Incoming VOI"
              description="Get notified for incoming VOI payments"
              value={preferences.voiPayments}
              onValueChange={(value) => updatePreference('voiPayments', value)}
              disabled={!notificationsEnabled}
            />
            <NumberInputSetting
              icon="filter-outline"
              label="Minimum VOI Amount"
              description="Only notify for amounts above this threshold"
              value={microVoiToVoi(preferences.minVoiAmount)}
              onValueChange={(value) =>
                updatePreference('minVoiAmount', voiToMicroVoi(value))
              }
              suffix="VOI"
              disabled={!notificationsEnabled || !preferences.voiPayments}
            />
            <SettingToggle
              icon="ribbon-outline"
              label="Block Rewards"
              description="Get notified when you receive a block reward for proposing a block"
              value={preferences.blockRewards}
              onValueChange={(value) => updatePreference('blockRewards', value)}
              disabled={!notificationsEnabled || !preferences.voiPayments}
            />
            <SettingToggle
              icon="cube-outline"
              label="ARC-200 Tokens"
              description="Get notified for incoming token transfers"
              value={preferences.arc200Transfers}
              onValueChange={(value) =>
                updatePreference('arc200Transfers', value)
              }
              disabled={!notificationsEnabled}
            />
            <SettingToggle
              icon="image-outline"
              label="NFT Transfers"
              description="Get notified when you receive NFTs"
              value={preferences.arc72Transfers}
              onValueChange={(value) =>
                updatePreference('arc72Transfers', value)
              }
              disabled={!notificationsEnabled}
            />
            <SettingToggle
              icon="arrow-up-outline"
              label="Outgoing Confirmations"
              description="Get notified when your sent transactions confirm"
              value={preferences.outgoingConfirmations}
              onValueChange={(value) =>
                updatePreference('outgoingConfirmations', value)
              }
              disabled={!notificationsEnabled}
            />
          </GlassCard>

          {/* Info Card */}
          <GlassBanner style={styles.infoCard}>
            <View style={styles.infoContent}>
              <Ionicons
                name="information-circle-outline"
                size={24}
                color={theme.colors.primaryDark}
                style={{ marginRight: theme.spacing.sm }}
              />
              <Text
                style={[styles.infoText, { color: themeColors.textSecondary }]}
              >
                Push notifications are sent via secure servers. Message content
                is never shared - only notification that a message was received.
              </Text>
            </View>
          </GlassBanner>
        </Animated.ScrollView>

        {/* Account Selection Modal */}
        <AccountListModal
          isVisible={isAccountModalVisible}
          onClose={() => setIsAccountModalVisible(false)}
          onAddAccount={() => {
            // Just close the modal - we don't navigate to add account from here
            setIsAccountModalVisible(false);
          }}
          onAccountSelect={handleAccountSelect}
        />
      </TabBarForm>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    content: {
      flexGrow: 1,
      paddingHorizontal: theme.spacing.md,
      paddingTop: theme.spacing.md,
      paddingBottom: theme.spacing.xxl,
    },
    centerContent: {
      marginHorizontal: theme.spacing.md,
      marginVertical: 'auto',
      borderRadius: theme.borderRadius.xl,
      flexShrink: 1,
      paddingVertical: theme.spacing.xl,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.xl,
    },
    section: {
      marginBottom: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
      overflow: 'hidden',
    },
    loadingText: {
      marginTop: theme.spacing.md,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
    },
    tile: {
      padding: theme.spacing.md,
      backgroundColor: theme.colors.primaryLight,
      borderRadius: theme.borderRadius.lg,
    },
    unavailableTitle: {
      marginTop: theme.spacing.lg,
      fontSize: theme.typography.heading3.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      textAlign: 'center',
    },
    unavailableText: {
      marginTop: theme.spacing.sm,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
      textAlign: 'center',
      lineHeight: 22,
    },
    infoCard: {
      marginTop: theme.spacing.md,
      marginBottom: theme.spacing.xl,
    },
    infoContent: {
      flexDirection: 'row',
      alignItems: 'flex-start',
    },
    infoText: {
      flex: 1,
      fontSize: theme.typography.bodySmall.fontSize,
      color: theme.colors.textMuted,
      lineHeight: 18,
    },
    watchWarning: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      backgroundColor: `${theme.colors.warning}15`,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    watchWarningText: {
      flex: 1,
      fontSize: theme.typography.caption.fontSize,
      color: theme.colors.warning,
    },
    deviceSettingsNotice: {
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      backgroundColor: `${theme.colors.warning}15`,
    },
    deviceSettingsNoticeRow: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    deviceSettingsNoticeText: {
      flex: 1,
      fontSize: theme.typography.caption.fontSize,
      color: theme.colors.text,
    },
    openSettingsButton: {
      alignSelf: 'flex-start',
      minHeight: 44,
      justifyContent: 'center',
      marginTop: theme.spacing.xs,
    },
    openSettingsButtonText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.primaryDark,
    },
  });
