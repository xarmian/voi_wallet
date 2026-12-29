import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { GlassSurface } from '@/components/common/GlassSurface';
import { CoastSafeArea } from '@/components/common/CoastSafeArea';
import React, { useCallback, useState } from 'react';
import {
  Alert,
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  Platform,
} from 'react-native';

import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import {
  RouteProp,
  useRoute,
  useNavigation,
  useFocusEffect,
  CommonActions,
} from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import { canonicalAddress } from '@/utils/canonicalAddress';
import { useWalletStore } from '@/store/walletStore';
import { AccountType } from '@/types/wallet';
import { onboardingNeedsSecuritySetup } from '@/services/secure/orphanPin';
import { RootStackParamList } from '@/navigation/AppNavigator';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useFullWidthBar } from '@/hooks/useContentWidth';
import { useTheme } from '@/contexts/ThemeContext';
import { Theme } from '@/constants/themes';
import KeyboardAwareScrollView from '@/components/common/KeyboardAwareScrollView';
import { getFromClipboard } from '@/utils/clipboard';

type AddWatchAccountScreenNavigationProp = NativeStackNavigationProp<
  RootStackParamList,
  'AddWatchAccount'
>;

type AddWatchAccountScreenRouteProp = RouteProp<
  RootStackParamList,
  'AddWatchAccount'
>;

export default function AddWatchAccountScreen() {
  const tabBar = useTabBarLayout();
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const fullWidthBar = useFullWidthBar(theme.spacing.lg);
  const navigation = useNavigation<AddWatchAccountScreenNavigationProp>();
  const route = useRoute<AddWatchAccountScreenRouteProp>();
  const addWatchAccount = useWalletStore((state) => state.addWatchAccount);

  const [address, setAddress] = useState('');
  const [label, setLabel] = useState('');
  const [notes, setNotes] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  // Cross-platform alert helper
  const showAlert = (
    title: string,
    message: string,
    buttons?: { text: string; onPress?: () => void }[]
  ) => {
    if (Platform.OS === 'web') {
      window.alert(`${title}\n\n${message}`);
      buttons?.[0]?.onPress?.();
    } else {
      Alert.alert(title, message, buttons);
    }
  };

  useFocusEffect(
    useCallback(() => {
      if (route.params?.isOnboarding) {
        return undefined;
      }

      const state = navigation.getState() as
        | {
            type?: string;
            routes?: { name: string; params?: unknown }[];
          }
        | undefined;

      if (
        state?.type === 'stack' &&
        state.routes?.length === 1 &&
        state.routes[0]?.name === 'AddWatchAccount'
      ) {
        const currentParams = state.routes[0]?.params;

        // Cross-navigator reset (SettingsMain lives in the parent Settings
        // stack); CommonActions.reset accepts dynamic route names without casts.
        navigation.dispatch(
          CommonActions.reset({
            index: 1,
            routes: [
              { name: 'SettingsMain' },
              {
                name: 'AddWatchAccount',
                params: currentParams as { isOnboarding?: boolean } | undefined,
              },
            ],
          })
        );
      }

      return undefined;
    }, [navigation, route.params?.isOnboarding])
  );

  const validateAddress = (addr: string): boolean =>
    canonicalAddress(addr.trim()) !== null;

  const handleAddWatchAccount = async () => {
    const trimmedAddress = address.trim();

    if (!trimmedAddress) {
      showAlert('Error', 'Please enter an Algorand address');
      return;
    }

    const watchAddress = canonicalAddress(trimmedAddress);
    if (!watchAddress) {
      showAlert('Error', 'Please enter a valid Algorand address');
      return;
    }

    setIsLoading(true);

    try {
      const isOnboarding = route.params?.isOnboarding;

      if (isOnboarding) {
        // For onboarding, route through SecuritySetup when there is no PIN or
        // only an orphan one (TASK-417); a strict read failure is caught below.
        if (await onboardingNeedsSecuritySetup()) {
          // No PIN setup - route through SecuritySetupScreen with a placeholder account
          const watchAccount = {
            id: `watch-${Date.now()}`,
            address: watchAddress,
            name:
              label.trim() ||
              `Watch Account ${new Date().toLocaleDateString()}`,
            type: 'watch' as const,
            isValid: true,
            isDuplicate: false,
          };

          navigation.navigate('SecuritySetup', {
            accounts: [watchAccount],
            source: 'watch',
          });
          return;
        }
      }

      // Proceed with adding the watch account
      await addWatchAccount({
        type: AccountType.WATCH,
        address: watchAddress,
        label: label.trim() || undefined,
        notes: notes.trim() || undefined,
      });

      if (isOnboarding) {
        // PIN exists - navigate to Main app after adding watch account
        showAlert('Success', 'Watch account added successfully!', [
          { text: 'OK', onPress: () => navigation.navigate('Main') },
        ]);
      } else {
        showAlert('Success', 'Watch account added successfully!', [
          { text: 'OK', onPress: () => navigation.goBack() },
        ]);
      }
    } catch (error) {
      console.error('Failed to add watch account:', error);
      const errorMessage =
        error instanceof Error ? error.message : 'Failed to add watch account';
      showAlert('Error', errorMessage);
    } finally {
      setIsLoading(false);
    }
  };

  const handlePasteAddress = async () => {
    try {
      const clipboardText = (await getFromClipboard()).trim();
      if (clipboardText && validateAddress(clipboardText)) {
        setAddress(clipboardText);
      } else {
        showAlert(
          'Error',
          'Clipboard does not contain a valid Algorand address'
        );
      }
    } catch (error) {
      console.error('Failed to paste from clipboard:', error);
      showAlert('Error', 'Failed to access clipboard');
    }
  };

  const isAddressValid = validateAddress(address);

  return (
    <CoastSafeArea style={styles.container} edges={tabBar.safeEdges}>
      {/* Header */}
      <View style={[styles.header, fullWidthBar]}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => navigation.goBack()}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons name="arrow-back" size={24} color={theme.colors.text} />
        </TouchableOpacity>
        <Text style={styles.title}>Add Watch Account</Text>
        <View style={styles.placeholder} />
      </View>

      <KeyboardAwareScrollView
        inTabScreen={tabBar.inTabs}
        style={styles.content}
        contentContainerStyle={styles.scrollContent}
        footer={
          <View style={styles.buttonContainer}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Add Watch Account"
              accessibilityState={{ busy: isLoading }}
              style={[
                styles.addButton,
                (!isAddressValid || isLoading) && styles.disabledButton,
              ]}
              onPress={handleAddWatchAccount}
              disabled={!isAddressValid || isLoading}
            >
              {isLoading ? (
                <ActivityIndicator color={theme.colors.buttonText} />
              ) : (
                <>
                  <Ionicons
                    name="eye-outline"
                    size={20}
                    color={theme.colors.buttonText}
                  />
                  <Text style={styles.addButtonText}>Add Watch Account</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        }
        footerStyle={styles.footer}
        footerTestID="add-watch-account-footer"
      >
        {/* Information Card */}
        <GlassSurface level={2} style={styles.infoCard}>
          <Ionicons
            name="eye-outline"
            size={24}
            color={theme.colors.primaryDark}
            style={styles.infoIcon}
          />
          <View style={styles.infoContent}>
            <Text style={styles.infoTitle}>Watch Only Account</Text>
            <Text style={styles.infoDescription}>
              Watch accounts allow you to monitor any Algorand address without
              requiring the private key. You can view balances and transaction
              history, but cannot send transactions.
            </Text>
          </View>
        </GlassSurface>

        {/* Address Input */}
        <View style={styles.inputSection}>
          <Text style={styles.inputLabel}>Algorand Address *</Text>
          <View style={styles.addressInputContainer}>
            <TextInput
              style={[
                styles.addressInput,
                address &&
                  (isAddressValid ? styles.validInput : styles.invalidInput),
              ]}
              value={address}
              onChangeText={setAddress}
              placeholder="Enter address (58 characters)"
              placeholderTextColor={theme.colors.placeholder}
              multiline
              textAlignVertical="top"
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
            />
            <TouchableOpacity
              style={styles.pasteButton}
              onPress={handlePasteAddress}
            >
              <Ionicons
                name="clipboard-outline"
                size={20}
                color={theme.colors.primaryDark}
              />
              <Text style={styles.pasteText}>Paste</Text>
            </TouchableOpacity>
          </View>
          {address && !isAddressValid && (
            <Text style={styles.errorText}>Invalid Algorand address</Text>
          )}
        </View>

        {/* Label Input */}
        <View style={styles.inputSection}>
          <Text style={styles.inputLabel}>Account Label (Optional)</Text>
          <TextInput
            style={styles.textInput}
            value={label}
            onChangeText={setLabel}
            placeholder="e.g., Trading Account, Cold Storage"
            placeholderTextColor={theme.colors.placeholder}
            maxLength={50}
          />
        </View>

        {/* Notes Input */}
        <View style={styles.inputSection}>
          <Text style={styles.inputLabel}>Notes (Optional)</Text>
          <TextInput
            style={[styles.textInput, styles.notesInput]}
            value={notes}
            onChangeText={setNotes}
            placeholder="Add any notes about this account..."
            placeholderTextColor={theme.colors.placeholder}
            multiline
            textAlignVertical="top"
            maxLength={200}
          />
        </View>
      </KeyboardAwareScrollView>
    </CoastSafeArea>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    footer: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
      paddingHorizontal: theme.spacing.lg,
    },
    scrollContent: {
      flexGrow: 1,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
      backgroundColor: theme.glassLevels[1].fill,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
    },
    backButton: {
      minHeight: 44,
      minWidth: 44,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.glassLevels[2].fill,
      borderRadius: theme.borderRadius.pill,
    },
    title: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
    },
    placeholder: { width: 44 },
    content: {
      flex: 1,
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.lg,
    },
    infoCard: {
      flexDirection: 'row',
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.lg,
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    infoIcon: {
      marginRight: theme.spacing.lg,
      marginTop: 2,
    },
    infoContent: {
      flex: 1,
    },
    infoTitle: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.primaryDark,
      marginBottom: 4,
    },
    infoDescription: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      lineHeight: 20,
    },
    inputSection: {
      marginBottom: theme.spacing.lg,
    },
    inputLabel: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
      // Text shadow for readability over NFT backgrounds
      textShadowColor:
        theme.mode === 'dark'
          ? 'rgba(0, 0, 0, 0.8)'
          : 'rgba(255, 255, 255, 0.9)',
      textShadowOffset: { width: 0, height: 0 },
      textShadowRadius: 10,
    },
    addressInputContainer: {
      position: 'relative',
    },
    addressInput: {
      backgroundColor: theme.glassLevels[2].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
      borderRadius: theme.borderRadius.lg,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.lg,
      paddingRight: 80,
      fontSize: 14,
      color: theme.colors.text,
      minHeight: 80,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    },
    validInput: {
      borderColor: theme.colors.success,
      backgroundColor: theme.glassLevels[2].fill,
    },
    invalidInput: {
      borderColor: theme.colors.error,
      backgroundColor: theme.glassLevels[2].fill,
    },
    pasteButton: {
      minHeight: 44,
      position: 'absolute',
      top: theme.spacing.md,
      right: theme.spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.colors.surface,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: 6,
      borderRadius: theme.borderRadius.md,
    },
    pasteText: {
      fontSize: 14,
      color: theme.colors.primaryDark,
      marginLeft: theme.spacing.xs,
      fontWeight: '500',
    },
    textInput: {
      minHeight: 48,
      backgroundColor: theme.glassLevels[2].fill,
      borderWidth: 1,
      borderColor: theme.glassLevels[2].border,
      borderRadius: theme.borderRadius.lg,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.lg,
      fontSize: 16,
      color: theme.colors.text,
    },
    notesInput: {
      minHeight: 80,
      textAlignVertical: 'top',
    },
    errorText: {
      fontSize: 14,
      color: theme.colors.error,
      marginTop: theme.spacing.xs,
    },
    buttonContainer: { paddingVertical: theme.spacing.lg },
    addButton: {
      ...theme.glowShadows.md,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.primary,
      borderRadius: theme.borderRadius.lg,
      paddingVertical: theme.spacing.md,
      paddingHorizontal: theme.spacing.lg,
    },
    disabledButton: {
      backgroundColor: theme.colors.textMuted,
    },
    addButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.buttonText,
      marginLeft: theme.spacing.sm,
    },
  });
