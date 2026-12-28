import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import React, { useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Alert,
  Share,
  ActivityIndicator,
  Pressable,
  TextInput,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  useRoute,
  useNavigation,
  CommonActions,
  CompositeNavigationProp,
} from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import type {
  WalletStackParamList,
  MainTabParamList,
  RootStackParamList,
} from '@/navigation/AppNavigator';
import { PublicAddressQR } from '@/components/common/PublicAddressQR';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useBalanceAutoRefresh } from '@/hooks/useBalanceAutoRefresh';
import { useButtonRowStyles } from '@/hooks/useButtonRowStyles';
import { FIT_ONE_LINE, useEnlargedText } from '@/hooks/useEnlargedText';
import { Theme } from '@/constants/themes';
import { isAssetListIncomplete } from '@/utils/unresolvedAssets';
import { useTheme } from '@/contexts/ThemeContext';
import { useActiveAccount, useActiveAccountBalance } from '@/store/walletStore';
import { useAppMode } from '@/store/remoteSignerStore';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import type { NetworkConfiguration } from '@/types/network';
import {
  formatBaseUnitsToAmount,
  parseAmountToBaseUnits,
} from '@/utils/bigint';
import {
  buildPaymentRequestUri,
  paymentRequestPrefix,
} from '@/utils/paymentRequestUri';
import NetworkAssetSelector from '@/components/send/NetworkAssetSelector';
import AccountListModal from '@/components/account/AccountListModal';
import AddAccountModal from '@/components/account/AddAccountModal';
import UniversalHeader from '@/components/common/UniversalHeader';
import NetworkBadge from '@/components/network/NetworkBadge';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import KeyboardAwareScrollView from '@/components/common/KeyboardAwareScrollView';
import { GlassButton } from '@/components/common/GlassButton';
import { useFalconRecordCheck } from '@/hooks/useFalconRecordCheck';
import { FALCON_RECORD_CHECK_COPY } from '@/services/secure/falcon/postQuantum';

interface ReceiveScreenRouteParams {
  assetName?: string;
  assetId?: number;
  accountId?: string;
}

// ReceiveScreen lives in the wallet stack but can also navigate up to the
// Settings tab (account management) and to root-level import screens.
type ReceiveScreenNavigationProp = CompositeNavigationProp<
  NativeStackNavigationProp<WalletStackParamList>,
  CompositeNavigationProp<
    BottomTabNavigationProp<MainTabParamList>,
    NativeStackNavigationProp<RootStackParamList>
  >
>;

export default function ReceiveScreen() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const { scrollY } = useHeaderFrost();
  const navigation = useNavigation<ReceiveScreenNavigationProp>();
  const [isAccountModalVisible, setIsAccountModalVisible] = useState(false);
  const [isAddAccountModalVisible, setIsAddAccountModalVisible] =
    useState(false);

  const route = useRoute();
  const routeParams = route.params as ReceiveScreenRouteParams | undefined;
  const contextAssetName = routeParams?.assetName;
  // The active network's native token names a bare Receive and its balance.
  const network = useCurrentNetworkConfig();

  const activeAccount = useActiveAccount();
  const appMode = useAppMode();
  useBalanceAutoRefresh(activeAccount?.id, appMode !== 'signer');

  // A post-quantum address is shown, copied or shared only once this device's
  // key for the record is checked to derive it; anything else blocks Receive.
  const receiveGate = useFalconRecordCheck(activeAccount);
  const addressShown =
    receiveGate === 'not-post-quantum' || receiveGate === 'ok';
  const blockedCopy =
    receiveGate === 'not-post-quantum' ||
    receiveGate === 'ok' ||
    receiveGate === 'checking'
      ? null
      : FALCON_RECORD_CHECK_COPY[receiveGate];

  const { theme } = useTheme();

  const handleAccountSelectorPress = () => {
    setIsAccountModalVisible(true);
  };

  const handleAccountModalClose = () => {
    setIsAccountModalVisible(false);
  };

  const handleAddAccount = () => {
    setIsAccountModalVisible(false);
    setIsAddAccountModalVisible(true);
  };

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title={
            contextAssetName
              ? `Receive ${contextAssetName}`
              : `Receive ${network.nativeToken}`
          }
          onAccountSelectorPress={handleAccountSelectorPress}
          showBackButton={true}
          onBackPress={() => navigation.goBack()}
          rightAction={<NetworkBadge compact />}
        />

        <KeyboardAwareScrollView
          inTabScreen={tabBar.inTabs}
          onScroll={(event) => scrollY.set(event.nativeEvent.contentOffset.y)}
          scrollEventThrottle={16}
          style={styles.scrollView}
          contentContainerStyle={tabBar.content(styles.content)}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {activeAccount && !addressShown && (
            <GlassSurface level={2} style={styles.checkCard}>
              {receiveGate === 'checking' ? (
                <>
                  <ActivityIndicator color={theme.colors.primary} />
                  <Text
                    style={[
                      styles.checkText,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    Checking this account&apos;s key…
                  </Text>
                </>
              ) : (
                <>
                  <Ionicons
                    name="warning"
                    size={28}
                    color={
                      receiveGate === 'mismatch'
                        ? theme.colors.error
                        : theme.colors.warning
                    }
                  />
                  <Text
                    style={[styles.checkText, { color: theme.colors.text }]}
                  >
                    {blockedCopy}
                  </Text>
                </>
              )}
            </GlassSurface>
          )}

          {/* A new account, network or gate result must never reuse a draft. */}
          <ReceiveContent
            key={`${network.id}:${activeAccount?.id}:${activeAccount?.address}:${addressShown}:${routeParams?.assetId}`}
            address={addressShown ? activeAccount?.address : undefined}
            network={network}
            routeAssetId={routeParams?.assetId}
          />
        </KeyboardAwareScrollView>

        {/* Account List Modal */}
        <AccountListModal
          isVisible={isAccountModalVisible}
          onClose={handleAccountModalClose}
          onAddAccount={handleAddAccount}
        />
        {/* Add Account Modal */}
        <AddAccountModal
          isVisible={isAddAccountModalVisible}
          onClose={() => setIsAddAccountModalVisible(false)}
          onCreateAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.dispatch(
              CommonActions.navigate({
                name: 'Settings',
                params: {
                  screen: 'CreateAccount',
                },
              })
            );
          }}
          onImportAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.dispatch(
              CommonActions.navigate({
                name: 'Settings',
                params: {
                  screen: 'MnemonicImport',
                },
              })
            );
          }}
          onImportLedgerAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.navigate('LedgerAccountImport');
          }}
          onImportQRAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.navigate('QRAccountImport');
          }}
          onAddWatchAccount={() => {
            setIsAddAccountModalVisible(false);
            navigation.navigate('Settings', { screen: 'AddWatchAccount' });
          }}
        />
      </SafeAreaView>
    </NFTBackground>
  );
}

interface RequestDraft {
  amount: string;
  label: string;
  note: string;
  assetId: number;
}

function ReceiveContent({
  address,
  network,
  routeAssetId,
}: {
  address?: string;
  network: NetworkConfiguration;
  routeAssetId?: number;
}) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const buttonRow = useButtonRowStyles();
  const enlarged = useEnlargedText();
  const activeAccountBalance = useActiveAccountBalance();
  const accountBalance = activeAccountBalance.balance;
  const isLoading = activeAccountBalance.isLoading;
  const [draft, setDraft] = useState<RequestDraft | null>(null);

  const assets = accountBalance?.assets;
  const prefix = paymentRequestPrefix(network);
  const isArc200 =
    routeAssetId !== undefined &&
    assets?.some(
      (asset) =>
        asset.assetType === 'arc200' &&
        (asset.contractId === routeAssetId || asset.assetId === routeAssetId)
    );
  // Its decimals and type are unknown. The native token must not take its place.
  const routeAssetMissing =
    !!routeAssetId && !assets?.some((asset) => asset.assetId === routeAssetId);
  const unavailable = !prefix
    ? "Payment requests aren't available on this network."
    : isArc200
      ? 'Payment requests work for the native token and standard assets.'
      : !routeAssetMissing
        ? null
        : !accountBalance || isAssetListIncomplete(accountBalance)
          ? "This token isn't loaded right now, so you can't request an amount of it."
          : "This account doesn't hold this token, so you can't request an amount of it.";

  const tokens = useMemo(() => {
    const native = {
      networkId: network.id,
      assetId: 0,
      decimals: network.nativeDecimals,
      symbol: network.nativeToken,
      name: network.nativeTokenName,
      balance: accountBalance?.amount ?? 0n,
    };
    const held = (accountBalance?.assets ?? [])
      .filter((asset) => asset.assetType !== 'arc200')
      .map((asset) => {
        const symbol =
          asset.unitName ||
          asset.symbol ||
          asset.name ||
          `Asset ${asset.assetId}`;
        return {
          networkId: network.id,
          assetId: asset.assetId,
          decimals: asset.decimals,
          symbol,
          name: asset.name || symbol,
          balance: asset.amount,
          imageUrl: asset.imageUrl,
        };
      });
    return [native, ...held];
  }, [network, accountBalance]);
  const defaultToken =
    tokens.find((item) => item.assetId === routeAssetId) ?? tokens[0];
  // A balance refresh can remove the selected holding. Never apply its
  // amount to a different token.
  const token =
    tokens.find((item) => item.assetId === draft?.assetId) ?? defaultToken;
  if (draft && (unavailable || token.assetId !== draft.assetId)) {
    setDraft(null);
    return null;
  }

  const { uri, errors } =
    address && prefix && draft
      ? buildPaymentRequestUri({
          ...draft,
          prefix,
          address,
          decimals: token.decimals,
          assetId: token.assetId === 0 ? undefined : token.assetId,
        })
      : { uri: null, errors: {} };
  const summary =
    uri && draft
      ? formatBaseUnitsToAmount(
          parseAmountToBaseUnits(draft.amount, token.decimals),
          token.decimals
        ) +
        ' ' +
        token.symbol
      : '';

  const copy = async (value: string) => {
    const target = value === address ? 'address' : 'link';
    try {
      await Clipboard.setStringAsync(value);
      Alert.alert(
        'Copied!',
        target === 'address'
          ? 'Address copied to clipboard'
          : 'Link copied to clipboard'
      );
    } catch {
      Alert.alert('Error', `Failed to copy ${target}`);
    }
  };

  const share = async () => {
    if (!address) return;
    const heading = `${draft?.label || 'Payment request'}: ${summary}`.replace(
      /[\r\n\u2028\u2029]+/g,
      ' '
    );
    try {
      await Share.share(
        uri
          ? {
              message: `${heading}\n${uri}`,
              title: 'Payment Request',
            }
          : {
              // The same address works on every network, so name this one.
              message: `My wallet address on ${network.name}: ${address}`,
              title: `${network.name} Address`,
            }
      );
    } catch {
      Alert.alert(
        'Error',
        uri ? 'Failed to share link' : 'Failed to share address'
      );
    }
  };

  function formatBalance(amount: number | bigint) {
    const digits = amount.toString().padStart(network.nativeDecimals + 1, '0');
    const cut = digits.length - network.nativeDecimals;
    return network.nativeDecimals
      ? digits.slice(0, cut) + '.' + digits.slice(cut)
      : digits;
  }

  return (
    <>
      {address && (
        <GlassSurface level={2} style={styles.qrContainer}>
          <View style={styles.qrTile}>
            <PublicAddressQR value={uri ?? address} />
          </View>

          {uri && (
            <Text style={styles.summary} {...FIT_ONE_LINE}>
              {`Requesting ${summary}`}
            </Text>
          )}
          <View style={styles.addressContainer}>
            <Text style={[styles.addressLabel, { color: theme.colors.text }]}>
              Your Address
            </Text>
            <Pressable
              accessibilityRole="button"
              style={styles.addressBox}
              onPress={() => copy(address)}
              accessibilityLabel={`Your address, ${address}`}
              accessibilityHint="Copies the address to the clipboard"
            >
              <Text style={[styles.address, { color: theme.colors.text }]}>
                {address}
              </Text>
              <View style={styles.tapToCopyContainer}>
                <Ionicons
                  name="copy-outline"
                  size={14}
                  color={theme.colors.secondary}
                />
                <Text
                  style={[styles.tapToCopy, { color: theme.colors.secondary }]}
                >
                  Tap to copy
                </Text>
              </View>
            </Pressable>
          </View>
        </GlassSurface>
      )}

      {address &&
        (unavailable ? (
          <Text style={styles.unavailable}>{unavailable}</Text>
        ) : !draft ? (
          <GlassButton
            variant="secondary"
            fullWidth
            icon="add-circle-outline"
            label="Request an amount"
            onPress={() =>
              setDraft({
                amount: '',
                label: '',
                note: '',
                assetId: defaultToken.assetId,
              })
            }
          />
        ) : (
          <GlassSurface level={2} style={styles.requestCard}>
            <View>
              <Text style={styles.fieldLabel}>Amount</Text>
              <View style={styles.amountRow}>
                <TextInput
                  accessibilityLabel="Amount"
                  style={styles.amountInput}
                  placeholder="0"
                  placeholderTextColor={theme.colors.placeholder}
                  keyboardType="decimal-pad"
                  value={draft.amount}
                  onChangeText={(amount) => setDraft({ ...draft, amount })}
                />
                <NetworkAssetSelector
                  compact
                  tokenName={token.symbol}
                  options={tokens}
                  selectedNetworkId={network.id}
                  selectedAssetId={token.assetId}
                  onSelect={(_, assetId) => setDraft({ ...draft, assetId })}
                />
              </View>
              {errors.amount && (
                <Text style={styles.error} accessibilityRole="alert">
                  {errors.amount}
                </Text>
              )}
            </View>
            {(['label', 'note'] as const).map((field) => {
              const title = field === 'label' ? 'Label' : 'Note';
              return (
                <View key={field}>
                  <Text style={styles.fieldLabel}>{title} (optional)</Text>
                  <TextInput
                    accessibilityLabel={title}
                    style={[styles.input, field === 'note' && styles.note]}
                    multiline={field === 'note'}
                    value={draft[field]}
                    onChangeText={(text) =>
                      setDraft({ ...draft, [field]: text })
                    }
                  />
                  {errors[field] && (
                    <Text style={styles.error} accessibilityRole="alert">
                      {errors[field]}
                    </Text>
                  )}
                </View>
              );
            })}
            <GlassButton
              variant="ghost"
              label="Clear request"
              icon="close-circle-outline"
              onPress={() => setDraft(null)}
            />
          </GlassSurface>
        ))}
      {isLoading && (
        <GlassSurface level={2} style={styles.balanceContainer}>
          <View style={styles.loadingBalance}>
            <ActivityIndicator size="small" color={theme.colors.primary} />
            <Text style={styles.loadingText}>Loading balance...</Text>
          </View>
        </GlassSurface>
      )}

      {accountBalance && (
        <GlassSurface level={2} style={styles.balanceContainer}>
          <Text
            style={[styles.balanceLabel, { color: theme.colors.textSecondary }]}
          >
            Current Balance
          </Text>
          <Text
            style={[styles.balanceAmount, { color: theme.colors.text }]}
            {...(enlarged && FIT_ONE_LINE)}
          >
            {formatBalance(accountBalance.amount)} {network.nativeToken}
          </Text>
        </GlassSurface>
      )}

      {address && (
        <View style={[styles.buttonContainer, buttonRow.row]}>
          <GlassButton
            variant="primary"
            label={uri ? 'Copy Link' : 'Copy Address'}
            icon="copy-outline"
            onPress={() => copy(uri ?? address)}
            style={buttonRow.button}
          />
          <GlassButton
            variant="ghost"
            label={uri ? 'Share Link' : 'Share Address'}
            icon="share-outline"
            onPress={share}
            style={buttonRow.button}
          />
        </View>
      )}
    </>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    scrollView: {
      flex: 1,
    },
    content: {
      paddingHorizontal: theme.spacing.md,
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.xl,
      gap: 12,
      alignItems: 'center',
      minHeight: '100%',
    },
    loadingBalance: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
    },
    loadingText: {
      flexShrink: 1,
      fontSize: 16,
      color: theme.colors.textSecondary,
    },
    balanceContainer: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      alignItems: 'center',
      width: '100%',
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      gap: theme.spacing.sm,
    },
    balanceLabel: { ...theme.typography.bodySmall },
    balanceAmount: { fontSize: 16, fontWeight: '700', maxWidth: '100%' },
    checkCard: {
      width: '100%',
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.xl,
      alignItems: 'center',
      gap: theme.spacing.md,
      marginBottom: theme.spacing.xl,
    },
    checkText: {
      fontSize: theme.typography.body.fontSize,
      textAlign: 'center',
      lineHeight: 22,
    },
    qrContainer: {
      width: '100%',
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.lg,
      gap: theme.spacing.md,
      alignItems: 'center',
    },
    qrTile: {
      backgroundColor: theme.colors.buttonText,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.sm,
      ...theme.shadows.sm,
    },
    addressContainer: { width: '100%', maxWidth: 300 },
    addressLabel: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      textAlign: 'center',
    },
    addressBox: { minHeight: 44, paddingTop: theme.spacing.sm },
    address: {
      ...theme.typography.mono,
      textAlign: 'center',
      fontFamily: 'monospace',
      marginBottom: theme.spacing.sm,
    },
    tapToCopyContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
    },
    tapToCopy: {
      fontSize: 12,
      textAlign: 'center',
      fontWeight: '500',
    },
    summary: {
      ...theme.typography.heading3,
      color: theme.colors.primaryDark,
      textAlign: 'center',
      maxWidth: '100%',
    },
    unavailable: {
      ...theme.typography.bodySmall,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },
    requestCard: {
      width: '100%',
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.md,
      gap: theme.spacing.md,
    },
    fieldLabel: {
      ...theme.typography.bodySmall,
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.xs,
    },
    amountRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
    },
    amountInput: {
      ...theme.typography.heading1,
      // Not the heading's: iOS reuses the native field and would carry the
      // spacing and the line height over to fields opened later.
      letterSpacing: 0,
      lineHeight: undefined,
      // Named, so that iOS drops the line height an earlier field left behind.
      textAlign: 'auto',
      color: theme.colors.text,
      flex: 1,
      minHeight: 56,
      minWidth: 44,
    },
    input: {
      ...theme.typography.body,
      color: theme.colors.text,
      backgroundColor: theme.colors.surfaceVariant,
      borderRadius: theme.borderRadius.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      minHeight: 44,
    },
    note: {
      minHeight: 72,
      maxHeight: 120,
      textAlignVertical: 'top',
    },
    error: {
      ...theme.typography.bodySmall,
      color: theme.colors.error,
      marginTop: theme.spacing.xs,
    },
    buttonContainer: {
      width: '100%',
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: theme.spacing.md,
    },
  });
