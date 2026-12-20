import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import algosdk from 'algosdk';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { useWallpaperLabelStyle } from '@/hooks/useWallpaperLabelStyle';
import { Theme } from '@/constants/themes';
import { useMessagesStore } from '@/store/messagesStore';
import { useActiveAccount } from '@/store/walletStore';
import { useMessagingSigner } from './useMessagingSigner';
import LedgerPromptHost from '@/components/ledger/LedgerPromptHost';
import { MessagingSignerNotice } from './MessagingSignerNotice';
import { formatAddress } from '@/utils/address';
import type { FriendsStackParamList } from '@/navigation/AppNavigator';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';

import { NameSearchFailed } from '@/components/common/NameSearchFailed';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useTheme } from '@/contexts/ThemeContext';
import { useIsMessagingEnabled } from '@/store/experimentalStore';
import { pendingCreations } from '@/services/messaging/groups/session';
import { GroupAvatar } from '@/components/social/GroupAvatar';
import { useRecipientSearch, type RecipientOption } from './useRecipientSearch';
import { RecipientRow, RecipientSearchField } from './RecipientRow';

export default function NewMessageScreen() {
  const tabBar = useTabBarLayout();
  const styles = useThemedStyles(createStyles);
  const labelStyle = useWallpaperLabelStyle();
  const { theme } = useTheme();
  const navigation =
    useNavigation<
      NativeStackNavigationProp<FriendsStackParamList, 'NewMessage'>
    >();
  const search = useRecipientSearch();
  const {
    friends,
    searchQuery,
    searchResults,
    isLoading,
    searchFailed,
    searchPending,
    isValidAddress,
    retrySearch,
  } = search;
  // Experimental feature guard - redirect if messaging is not enabled
  const isMessagingEnabled = useIsMessagingEnabled();
  useEffect(() => {
    if (!isMessagingEnabled) {
      navigation.goBack();
    }
  }, [isMessagingEnabled, navigation]);

  const activeAccount = useActiveAccount();
  const signer = useMessagingSigner(activeAccount);
  const { ready: signerReady, isLedgerLocked, canUseMessaging } = signer;
  const { checkKeyRegistration } = useMessagesStore();
  const address = activeAccount?.address;
  const [pending, setPending] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setPending(!!address && pendingCreations.has(address));
    }, [address])
  );
  const pendingCopy = 'Your last group is still being confirmed.';
  // Check key registration on focus - redirect if not registered
  useFocusEffect(
    useCallback(() => {
      const checkRegistration = async () => {
        if (address && signerReady && !isLedgerLocked) {
          let registered: boolean;
          try {
            registered = await checkKeyRegistration(address);
          } catch {
            // Not known. Chat reports it for the chosen recipient, with Retry.
            return;
          }
          if (!registered) {
            Alert.alert(
              'Messaging Not Enabled',
              'You need to enable encrypted messaging before you can send messages.',
              [
                {
                  text: 'OK',
                  onPress: () => navigation.goBack(),
                },
              ]
            );
          }
        }
      };
      checkRegistration();
    }, [address, isLedgerLocked, signerReady, checkKeyRegistration, navigation])
  );

  // Handle selecting a recipient
  const handleSelectRecipient = useCallback(
    (recipient: RecipientOption) => {
      if (!canUseMessaging) return;
      navigation.replace('Chat', {
        friendAddress: recipient.address,
        friendEnvoiName: recipient.name,
      });
    },
    [navigation, canUseMessaging]
  );

  // Handle starting chat with address
  const handleStartChatWithAddress = useCallback(() => {
    if (!canUseMessaging) return;
    const trimmedQuery = searchQuery.trim();
    if (algosdk.isValidAddress(trimmedQuery)) {
      const friend = friends.find((f) => f.address === trimmedQuery);
      navigation.replace('Chat', {
        friendAddress: trimmedQuery,
        friendEnvoiName: friend?.envoiName,
      });
    }
  }, [searchQuery, friends, navigation, canUseMessaging]);

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <LedgerPromptHost />
        <UniversalHeader
          title="New Message"
          showBackButton
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
        />

        <MessagingSignerNotice signer={signer} />

        <KeyboardAvoidingView
          style={styles.content}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          keyboardVerticalOffset={100}
        >
          <RecipientSearchField search={search} autoFocus />
          {/* Valid address action */}
          {isValidAddress && (
            <GlassSurface level={2} noBlur style={styles.addressAction}>
              <TouchableOpacity
                style={styles.addressActionTouchable}
                disabled={!canUseMessaging}
                onPress={handleStartChatWithAddress}
                accessibilityRole="button"
                accessibilityLabel={`Start conversation with ${formatAddress(searchQuery.trim())}`}
                hitSlop={12}
              >
                <Ionicons
                  name="chatbubble-outline"
                  size={20}
                  color={theme.colors.primary}
                />
                <Text style={styles.addressActionText}>
                  Start conversation with{' '}
                  <Text style={styles.addressActionAddress}>
                    {formatAddress(searchQuery.trim())}
                  </Text>
                </Text>
              </TouchableOpacity>
            </GlassSurface>
          )}

          {/* Recipients List */}
          <ScrollView
            style={styles.scrollView}
            contentContainerStyle={tabBar.content(styles.listContent)}
            keyboardShouldPersistTaps="handled"
          >
            {!searchQuery.trim() && (
              <GlassSurface level={2} noBlur style={styles.newGroup}>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={
                    pending ? 'New group, ' + pendingCopy : 'New group'
                  }
                  disabled={!canUseMessaging || pending}
                  accessibilityState={{ disabled: !canUseMessaging || pending }}
                  style={styles.groupRow}
                  onPress={() => {
                    if (
                      canUseMessaging &&
                      address &&
                      !pendingCreations.has(address)
                    )
                      navigation.navigate('NewGroup');
                  }}
                >
                  <GroupAvatar address={address ?? ''} size={44} />
                  <View style={styles.content}>
                    <Text style={styles.groupLabel}>New group</Text>
                    {pending && (
                      <Text style={styles.groupDetail}>{pendingCopy}</Text>
                    )}
                  </View>
                  {!pending && (
                    <Ionicons
                      name="chevron-forward"
                      size={20}
                      color={theme.colors.textMuted}
                    />
                  )}
                </TouchableOpacity>
              </GlassSurface>
            )}
            {!searchQuery.trim() && friends.length > 0 && (
              <Text style={[styles.sectionTitle, labelStyle]}>Friends</Text>
            )}
            {searchResults.map((recipient, index) => (
              <RecipientRow
                first={index === 0}
                last={index === searchResults.length - 1}
                key={recipient.address}
                recipient={recipient}
                disabled={!canUseMessaging}
                onPress={() => handleSelectRecipient(recipient)}
              />
            ))}

            {searchFailed && <NameSearchFailed onRetry={retrySearch} />}

            {searchQuery.trim().length > 1 &&
              searchResults.length === 0 &&
              !isLoading &&
              !searchPending &&
              !searchFailed &&
              !isValidAddress && (
                <View style={styles.emptyState}>
                  <Ionicons
                    name="search-outline"
                    size={48}
                    color={theme.colors.textMuted}
                  />
                  <Text style={styles.emptyText}>
                    No results found. Try an address or Envoi name.
                  </Text>
                </View>
              )}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    content: {
      flex: 1,
    },
    addressAction: {
      borderRadius: theme.borderRadius.lg,
      marginHorizontal: theme.spacing.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    addressActionTouchable: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
    },
    addressActionText: {
      flexShrink: 1,
      fontSize: 14,
      color: theme.colors.text,
    },
    addressActionAddress: {
      color: theme.colors.primaryDark,
      fontWeight: '500',
    },
    scrollView: {
      flex: 1,
    },
    listContent: {
      padding: theme.spacing.md,
      paddingBottom: theme.spacing.xl,
    },
    sectionTitle: {
      fontSize: 12,
      fontWeight: '600',
      color: theme.colors.textMuted,
      textTransform: 'uppercase',
      marginBottom: theme.spacing.sm,
      marginLeft: theme.spacing.xs,
    },
    newGroup: {
      borderRadius: theme.borderRadius.xl,
      marginBottom: theme.spacing.md,
    },
    groupRow: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: theme.spacing.md,
      gap: theme.spacing.md,
    },
    groupLabel: {
      ...theme.typography.body,
      color: theme.colors.text,
      fontWeight: '500',
    },
    groupDetail: {
      ...theme.typography.bodySmall,
      color: theme.colors.textMuted,
    },
    emptyState: {
      alignItems: 'center',
      paddingVertical: theme.spacing.xl,
    },
    emptyText: {
      fontSize: 14,
      color: theme.colors.textMuted,
      textAlign: 'center',
      marginTop: theme.spacing.md,
    },
  });
