/**
 * Add or edit a custom network (Settings > Network > Custom networks). Saving
 * checks the nodes first: while the check runs every field is locked and the
 * screen can't be left; a failure shows one fixed message and saves nothing.
 * In edit the genesis is read-only and saved tokens are never shown. The
 * active network can't be edited; the screen offers a switch away instead.
 */
import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { ThemedSwitch } from '@/components/common/ThemedSwitch';
import { GlassBanner } from '@/components/common/GlassBanner';
import { GlassSurface } from '@/components/common/GlassSurface';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { useNavigation, useRoute } from '@react-navigation/native';
import { BottomTabBarHeightContext } from '@react-navigation/bottom-tabs';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RouteProp } from '@react-navigation/native';
import {
  SafeAreaView,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import type { SettingsStackParamList } from '@/navigation/AppNavigator';
import { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { NFTBackground } from '@/components/common/NFTBackground';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useCurrentNetwork } from '@/store/networkStore';
import {
  DEFAULT_NETWORK_ID,
  findNetworkConfig,
  getNetworkConfig,
} from '@/services/network/config';
import {
  CustomNetworkInputError,
  getStoredCustomNetwork,
  validateCustomNetworkInput,
  type CustomNetworkFieldErrors,
  type CustomNetworkInput,
} from '@/services/network/customNetworks';
import {
  addCustomNetwork,
  deleteCustomNetwork,
  editCustomNetwork,
} from '@/services/network/customNetworkActions';
import { switchNetworkByPerson } from '@/services/network/switchByPerson';

type FormField = keyof CustomNetworkFieldErrors;

const PRIVACY_LINE =
  "This node will see this wallet's addresses and balances on this network.";

export default function CustomNetworkFormScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<SettingsStackParamList>>();
  const route =
    useRoute<RouteProp<SettingsStackParamList, 'CustomNetworkForm'>>();
  const networkId = route.params?.networkId;
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  // Inside a tab the tab bar already clears the home indicator; outside one,
  // keep the safe-area inset.
  const tabBarHeight = useContext(BottomTabBarHeightContext) ?? 0;
  const bottomInset = tabBarHeight > 0 ? 0 : insets.bottom;
  const currentNetwork = useCurrentNetwork();

  // Read once: the form edits a snapshot of the saved entry.
  const [saved] = useState(() =>
    networkId ? getStoredCustomNetwork(networkId) : undefined
  );
  const config = networkId ? findNetworkConfig(networkId) : undefined;
  const isEdit = saved !== undefined;
  const isActive = isEdit && currentNetwork === networkId;
  const defaultName = getNetworkConfig(DEFAULT_NETWORK_ID).name;

  const [input, setInput] = useState<CustomNetworkInput>(() => ({
    name: saved?.name ?? '',
    nativeToken: saved?.nativeToken ?? '',
    algodUrl: saved?.algodUrl ?? '',
    algodToken: '',
    indexerUrl: saved?.indexerUrl ?? '',
    indexerToken: '',
    genesisId: saved?.genesisId ?? '',
    genesisHash: saved?.genesisHash ?? '',
    removeAlgodToken: false,
    removeIndexerToken: false,
  }));
  const [shownErrors, setShownErrors] = useState<CustomNetworkFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const checkingRef = useRef(false);

  // Check and save (and any form error) is pinned below the scroll view, so
  // it's reachable without scrolling a form taller than the screen.
  const showFooter = !isActive || !!formError;
  const { scrollY, onScroll } = useHeaderFrost();
  const styles = useMemo(
    () => createStyles(theme, bottomInset, showFooter),
    [theme, bottomInset, showFooter]
  );

  const locked = checking || isActive;
  const errors = validateCustomNetworkInput(
    input,
    isEdit ? 'edit' : 'add',
    networkId
  );

  // Leaving is blocked while the check runs (back button, Android Back and,
  // with the gesture switched off, the swipe).
  useEffect(() => {
    navigation.setOptions({ gestureEnabled: !checking });
  }, [navigation, checking]);
  useEffect(
    () =>
      navigation.addListener('beforeRemove', (event) => {
        if (checkingRef.current) event.preventDefault();
      }),
    [navigation]
  );

  const set = (field: keyof CustomNetworkInput, value: string | boolean) =>
    setInput((prior) => ({ ...prior, [field]: value }));
  const showError = (field: FormField) =>
    setShownErrors((prior) => ({ ...prior, [field]: errors[field] }));

  const handleSave = async () => {
    if (locked) return;
    setFormError(null);
    if (Object.keys(errors).length > 0) {
      setShownErrors(errors);
      return;
    }
    checkingRef.current = true;
    setChecking(true);
    try {
      if (isEdit && networkId) await editCustomNetwork(networkId, input);
      else await addCustomNetwork(input);
      checkingRef.current = false;
      setChecking(false);
      navigation.goBack();
      return;
    } catch (error) {
      if (error instanceof CustomNetworkInputError)
        setShownErrors(error.fields);
      setFormError(
        error instanceof Error ? error.message : "Couldn't save this network."
      );
    }
    checkingRef.current = false;
    setChecking(false);
  };

  const handleDelete = () => {
    if (!networkId || !config) return;
    Alert.alert(
      `Delete ${config.name}?`,
      `Its saved node tokens are deleted too.${isActive ? ` The wallet switches to ${defaultName} first.` : ''}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              await deleteCustomNetwork(networkId);
              // Deleting the active network switched first, which already
              // reset navigation to the tab roots.
              if (navigation.isFocused()) navigation.goBack();
            } catch (error) {
              setFormError(
                error instanceof Error
                  ? error.message
                  : "Couldn't delete this network."
              );
            }
          },
        },
      ]
    );
  };

  const field = (
    name: FormField,
    label: string,
    options: {
      editable?: boolean;
      secret?: boolean;
      placeholder?: string;
      upperCase?: boolean;
    } = {}
  ) => (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        // A read-only field, and every field while locked, is dimmed alike.
        style={[
          styles.input,
          (options.editable === false || locked) && styles.inputLocked,
        ]}
        value={String(input[name] ?? '')}
        onChangeText={(text) =>
          set(name, options.upperCase ? text.toUpperCase() : text)
        }
        onBlur={() => showError(name)}
        editable={options.editable !== false && !locked}
        secureTextEntry={options.secret}
        autoCorrect={false}
        autoCapitalize={options.upperCase ? 'characters' : 'none'}
        placeholder={options.placeholder}
        placeholderTextColor={theme.colors.textMuted}
      />
      {shownErrors[name] ? (
        <Text style={styles.fieldError}>{shownErrors[name]}</Text>
      ) : null}
    </View>
  );

  const tokenField = (
    name: 'algodToken' | 'indexerToken',
    label: string,
    remove: 'removeAlgodToken' | 'removeIndexerToken',
    tokenSet: boolean
  ) => (
    <>
      {field(name, label, {
        secret: true,
        placeholder: tokenSet ? 'Saved. Leave blank to keep.' : 'Optional',
      })}
      {tokenSet && (
        <View style={styles.switchRow}>
          <Text style={styles.switchLabel}>Remove saved token</Text>
          <ThemedSwitch
            hitSlop={{ top: 7, bottom: 7, left: 4, right: 4 }}
            value={!!input[remove]}
            onValueChange={(value) => set(remove, value)}
            disabled={locked}
            accessibilityLabel={`Remove saved ${label.toLowerCase()}`}
          />
        </View>
      )}
    </>
  );

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title={isEdit ? 'Edit network' : 'Add network'}
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
        />
        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          {isActive && config && (
            <GlassBanner style={styles.notice}>
              <Text style={styles.noticeText}>
                {`Switch to another network to edit ${config.name}.`}
              </Text>
              <TouchableOpacity
                style={styles.secondaryButton}
                onPress={() =>
                  void switchNetworkByPerson(DEFAULT_NETWORK_ID).catch(
                    (error) =>
                      setFormError(
                        error instanceof Error
                          ? error.message
                          : "Couldn't switch network."
                      )
                  )
                }
                accessibilityRole="button"
              >
                <Text style={styles.secondaryButtonText}>
                  {`Switch to ${defaultName}`}
                </Text>
              </TouchableOpacity>
            </GlassBanner>
          )}

          <GlassSurface level={2} style={styles.group}>
            <Text style={styles.privacy}>{PRIVACY_LINE}</Text>

            {field('name', 'Name')}
            {field('nativeToken', 'Token symbol', { upperCase: true })}
            {field('algodUrl', 'Algod URL', {
              placeholder: 'https://',
            })}
            {tokenField(
              'algodToken',
              'Algod token',
              'removeAlgodToken',
              !!saved?.algodTokenSet
            )}
            {field('indexerUrl', 'Indexer URL', {
              placeholder: 'https://',
            })}
            {tokenField(
              'indexerToken',
              'Indexer token',
              'removeIndexerToken',
              !!saved?.indexerTokenSet
            )}
            {field('genesisId', 'Genesis ID', { editable: !isEdit })}
            {field('genesisHash', 'Genesis hash', { editable: !isEdit })}
            {isEdit && (
              <Text style={styles.note}>
                To change these, delete the network and add it again.
              </Text>
            )}

            {isEdit && (
              <TouchableOpacity
                style={styles.deleteButton}
                onPress={handleDelete}
                disabled={checking}
                accessibilityRole="button"
              >
                <Text style={styles.deleteButtonText}>Delete network</Text>
              </TouchableOpacity>
            )}
          </GlassSurface>
        </Animated.ScrollView>
        {showFooter && (
          <GlassSurface
            level={3}
            style={styles.footer}
            testID="custom-network-footer"
          >
            {formError && <Text style={styles.formError}>{formError}</Text>}

            {!isActive && (
              <TouchableOpacity
                style={[styles.primaryButton, checking && styles.buttonBusy]}
                onPress={() => void handleSave()}
                disabled={checking}
                accessibilityRole="button"
                accessibilityState={{ disabled: checking, busy: checking }}
              >
                {checking && (
                  <ActivityIndicator
                    size="small"
                    color={StyleSheet.flatten(styles.primaryButtonText)?.color}
                  />
                )}
                <Text style={styles.primaryButtonText}>
                  {checking ? 'Checking node…' : 'Check and save'}
                </Text>
              </TouchableOpacity>
            )}
          </GlassSurface>
        )}
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (
  theme: Theme,
  bottomInset: number,
  footerShown: boolean
) =>
  StyleSheet.create({
    container: { flex: 1 },
    content: {
      padding: 16,
      // With the footer showing, it carries the bottom inset instead.
      paddingBottom: footerShown ? 24 : 24 + bottomInset,
    },
    footer: {
      paddingHorizontal: 16,
      paddingTop: 12,
      paddingBottom: 12 + bottomInset,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
    },
    privacy: {
      ...theme.typography.bodySmall,
      color: theme.colors.textMuted,
      marginBottom: 16,
    },
    group: { padding: theme.spacing.md, borderRadius: theme.borderRadius.xl },
    field: { marginBottom: 14 },
    label: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 6,
    },
    input: {
      backgroundColor: theme.colors.inputBackground,
      minHeight: 48,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.borderRadius.md,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 15,
      color: theme.colors.text,
    },
    inputLocked: { opacity: 0.6 },
    fieldError: {
      ...theme.typography.bodySmall,
      color: theme.colors.error,
      marginTop: 4,
    },
    switchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: -6,
      marginBottom: 14,
    },
    switchLabel: { fontSize: 14, color: theme.colors.text },
    note: {
      ...theme.typography.bodySmall,
      color: theme.colors.textMuted,
      marginTop: -6,
      marginBottom: 16,
    },
    notice: { marginBottom: theme.spacing.md, gap: 12 },
    noticeText: { fontSize: 15, color: theme.colors.text },
    formError: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.error,
      marginBottom: 12,
    },
    primaryButton: {
      ...theme.glowShadows.md,
      backgroundColor: theme.colors.primary,
      borderTopWidth: 1,
      borderTopColor: theme.colors.buttonHighlight,
      borderRadius: theme.borderRadius.lg,
      minHeight: 48,
      alignItems: 'center',
      justifyContent: 'center',
      flexDirection: 'row',
      gap: theme.spacing.sm,
      paddingVertical: 14,
    },
    buttonBusy: { opacity: 0.8 },
    primaryButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.buttonText,
    },
    secondaryButton: {
      minHeight: 44,
      minWidth: 44,
      justifyContent: 'center',
      alignItems: 'center',
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.primaryLight,
      padding: theme.spacing.sm,
    },
    secondaryButtonText: {
      fontSize: 15,
      fontWeight: '600',
      color: theme.colors.primaryDark,
    },
    deleteButton: {
      minHeight: 44,
      minWidth: 44,
      justifyContent: 'center',
      alignItems: 'center',
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.errorLight,
    },
    deleteButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.error,
    },
  });
