import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import { PeraAttribution } from '@/components/pera/PeraAttribution';
import { peraExplorerAssetUrl } from '@/services/assetMetadata/pera';
import type { Arc69Metadata } from '@/services/asaNft/standards';
import React, { useEffect, useState } from 'react';
import Animated from 'react-native-reanimated';
import { useHeaderFrost } from '@/hooks/useHeaderFrost';
import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import UniversalHeader from '@/components/common/UniversalHeader';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  Share,
  ActivityIndicator,
} from 'react-native';
import { Image } from 'expo-image';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import { useRoute, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import * as Clipboard from 'expo-clipboard';
import { NFTToken } from '@/types/nft';
import { NetworkId } from '@/types/network';
import { NFTStackParamList } from '@/navigation/AppNavigator';
import { NFTService } from '@/services/nft';
import { useTheme } from '@/contexts/ThemeContext';
import { stripDappText } from '@/utils/dappText';

interface NFTDetailRouteParams {
  nft: NFTToken;
}

export default function NFTDetailScreen() {
  const tabBar = useTabBarLayout();
  const [imageError, setImageError] = useState(false);
  const [isSettingTheme, setIsSettingTheme] = useState(false);
  const route = useRoute();
  const navigation =
    useNavigation<NativeStackNavigationProp<NFTStackParamList>>();
  const { nft } = route.params as NFTDetailRouteParams;
  const { theme, setNFTTheme } = useTheme();
  const { scrollY, onScroll } = useHeaderFrost();

  const [note, setNote] = useState<{
    key: string;
    metadata: Arc69Metadata;
  } | null>(null);
  const key =
    nft.asa && nft.networkId
      ? nft.networkId + ':' + nft.asa.assetId
      : undefined;
  useEffect(() => {
    if (
      !key ||
      !nft.asa ||
      nft.asa.standards.includes('arc3') ||
      nft.metadata.description ||
      nft.metadata.properties
    )
      return;
    let active = true;
    NFTService.fetchAsaNoteMetadata(nft)
      .then((metadata) => {
        if (active && metadata) setNote({ key, metadata });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [key, nft]);
  const metadata =
    note && note.key === key
      ? { ...nft.metadata, ...note.metadata }
      : nft.metadata;
  const id = nft.asa?.assetId ?? nft.contractId;
  const idLabel = nft.asa ? 'Asset ID' : 'Contract ID';

  const handleBackPress = () => {
    navigation.goBack();
  };

  const handleShareNFT = async () => {
    try {
      const message = `Check out my NFT: ${NFTService.getDisplayName(nft)} (${NFTService.getContractIdentifier(nft)})`;
      await Share.share({
        message,
        title: 'My NFT',
      });
    } catch (error) {
      console.error('Failed to share NFT:', error);
      Alert.alert('Error', 'Failed to share NFT');
    }
  };

  const handleCopyId = async () => {
    try {
      await Clipboard.setStringAsync(String(id));
      Alert.alert('Copied!', idLabel + ' copied to clipboard');
    } catch {
      Alert.alert(
        'Error',
        'Failed to copy ' + (nft.asa ? 'asset ID' : 'contract ID')
      );
    }
  };

  const handleCopyTokenId = async () => {
    try {
      await Clipboard.setStringAsync(nft.tokenId);
      Alert.alert('Copied!', 'Token ID copied to clipboard');
    } catch (error) {
      console.error('Failed to copy token ID:', error);
      Alert.alert('Error', 'Failed to copy token ID');
    }
  };

  const handleSend = () => {
    navigation.navigate('Send', {
      nftToken: nft,
      // NFTToken.networkId is a plain string id; the route expects NetworkId.
      networkId: nft.networkId as NetworkId | undefined,
    });
  };

  const handleSetAsTheme = async () => {
    if (!NFTService.hasValidImage(nft) || !nft.imageUrl) {
      Alert.alert('Cannot Set Theme', 'This NFT does not have a valid image.');
      return;
    }

    setIsSettingTheme(true);
    try {
      await setNFTTheme({
        contractId: nft.contractId,
        tokenId: nft.tokenId,
        imageUrl: nft.imageUrl!,
        nftName: NFTService.getDisplayName(nft),
      });
      Alert.alert('Success', 'Theme has been set successfully!');
    } catch (error) {
      console.error('Failed to set NFT theme:', error);
      Alert.alert(
        'Error',
        'Unable to set this NFT as your wallpaper. Please try another NFT.'
      );
    } finally {
      setIsSettingTheme(false);
    }
  };

  const formatDate = (round: number) => {
    // This is a rough approximation - in a real app you'd want to convert
    // the round number to an actual timestamp
    return `Round ${round.toLocaleString()}`;
  };

  const renderProperties = () => {
    const properties = NFTService.formatProperties({ ...nft, metadata });

    if (properties.length === 0) {
      return null;
    }

    return (
      <View style={styles.section}>
        <Text
          style={[
            theme.typography.heading3,
            styles.sectionTitle,
            { color: theme.colors.text },
          ]}
        >
          Properties
        </Text>
        <View style={styles.propertiesContainer}>
          {properties.map((property, index) => (
            <View
              key={index}
              style={[
                styles.propertyItem,
                {
                  backgroundColor: theme.colors.primaryLight,
                  borderRadius: theme.borderRadius.md,
                },
              ]}
            >
              <Text
                style={[
                  styles.propertyKey,
                  { color: theme.colors.textSecondary },
                ]}
              >
                {property.key}
              </Text>
              <Text
                style={[styles.propertyValue, { color: theme.colors.text }]}
              >
                {property.value}
              </Text>
            </View>
          ))}
        </View>
      </View>
    );
  };

  const imageUrl = nft.imageUrl ?? nft.thumbnailUrl;
  const showImage =
    NFTService.hasValidImage({ ...nft, imageUrl }) && !imageError;
  const description = stripDappText(metadata.description);

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          scrollY={scrollY}
          title="NFT Details"
          showBackButton
          backAccessibilityLabel="Go back"
          onBackPress={handleBackPress}
          showAccountSelector={false}
          rightAction={
            <View style={styles.headerActions}>
              {NFTService.hasValidImage(nft) && (
                <TouchableOpacity
                  style={styles.actionButton}
                  onPress={handleSetAsTheme}
                  disabled={isSettingTheme}
                  accessibilityRole="button"
                  accessibilityLabel="Set this NFT as app theme"
                  accessibilityState={{
                    disabled: isSettingTheme,
                    busy: isSettingTheme,
                  }}
                >
                  {isSettingTheme ? (
                    <ActivityIndicator
                      size="small"
                      color={theme.colors.primary}
                    />
                  ) : (
                    <Ionicons
                      name="color-palette-outline"
                      size={22}
                      color={theme.colors.primary}
                    />
                  )}
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={styles.actionButton}
                onPress={handleSend}
                accessibilityRole="button"
                accessibilityLabel="Send this NFT"
              >
                <Ionicons
                  name="send-outline"
                  size={22}
                  color={theme.colors.primary}
                />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.actionButton}
                onPress={handleShareNFT}
                accessibilityRole="button"
                accessibilityLabel="Share this NFT"
              >
                <Ionicons
                  name="share-outline"
                  size={22}
                  color={theme.colors.primary}
                />
              </TouchableOpacity>
            </View>
          }
        />

        <Animated.ScrollView
          contentContainerStyle={tabBar.content()}
          onScroll={onScroll}
          scrollEventThrottle={16}
          style={styles.content}
          showsVerticalScrollIndicator={false}
        >
          <GlassSurface level={2} style={styles.imageContainer}>
            {showImage ? (
              <Image
                source={{ uri: imageUrl! }}
                style={styles.nftImage}
                contentFit="cover"
                cachePolicy="memory-disk"
                recyclingKey={imageUrl}
                onError={() => setImageError(true)}
              />
            ) : (
              <View
                style={[
                  styles.placeholderImage,
                  { backgroundColor: theme.colors.surface },
                ]}
              >
                <Ionicons
                  name="image-outline"
                  size={64}
                  color={theme.colors.textSecondary}
                />
                <Text
                  style={[
                    styles.placeholderText,
                    { color: theme.colors.textSecondary },
                  ]}
                >
                  No Image Available
                </Text>
              </View>
            )}
          </GlassSurface>

          <GlassSurface level={2} style={styles.infoContainer}>
            <Text
              style={[
                theme.typography.heading2,
                styles.nftName,
                { color: theme.colors.text },
              ]}
            >
              {NFTService.getDisplayName(nft)}
            </Text>

            {description ? (
              <Text
                style={[
                  styles.nftDescription,
                  { color: theme.colors.textSecondary },
                ]}
              >
                {description}
              </Text>
            ) : null}

            <View style={styles.section}>
              <Text
                style={[
                  theme.typography.heading3,
                  styles.sectionTitle,
                  { color: theme.colors.text },
                ]}
              >
                Token Information
              </Text>

              <View
                style={[
                  styles.infoItem,
                  { borderBottomColor: theme.colors.border },
                ]}
              >
                <Text
                  style={[
                    styles.infoLabel,
                    { color: theme.colors.textSecondary },
                  ]}
                >
                  {idLabel}:
                </Text>
                <TouchableOpacity
                  style={styles.copyButton}
                  onPress={handleCopyId}
                  accessibilityRole="button"
                  accessibilityLabel={
                    'Copy ' + (nft.asa ? 'asset' : 'contract') + ' ID ' + id
                  }
                >
                  <Text
                    style={[
                      styles.infoValue,
                      { color: theme.colors.primaryDark },
                    ]}
                  >
                    {id}
                  </Text>
                  <Ionicons
                    name="copy-outline"
                    size={16}
                    color={theme.colors.primaryDark}
                  />
                </TouchableOpacity>
              </View>

              {nft.asa ? (
                nft.asa.unitName && (
                  <View
                    style={[
                      styles.infoItem,
                      { borderBottomColor: theme.colors.border },
                    ]}
                  >
                    <Text
                      style={[
                        styles.infoLabel,
                        { color: theme.colors.textSecondary },
                      ]}
                    >
                      Unit Name:
                    </Text>
                    <Text
                      style={[styles.infoValue, { color: theme.colors.text }]}
                    >
                      {nft.asa.unitName}
                    </Text>
                  </View>
                )
              ) : (
                <>
                  <View
                    style={[
                      styles.infoItem,
                      { borderBottomColor: theme.colors.border },
                    ]}
                  >
                    <Text
                      style={[
                        styles.infoLabel,
                        { color: theme.colors.textSecondary },
                      ]}
                    >
                      Token ID:
                    </Text>
                    <TouchableOpacity
                      style={styles.copyButton}
                      onPress={handleCopyTokenId}
                      accessibilityRole="button"
                      accessibilityLabel={`Copy token ID ${nft.tokenId}`}
                    >
                      <Text
                        style={[
                          styles.infoValue,
                          { color: theme.colors.primaryDark },
                        ]}
                      >
                        {nft.tokenId}
                      </Text>
                      <Ionicons
                        name="copy-outline"
                        size={16}
                        color={theme.colors.primaryDark}
                      />
                    </TouchableOpacity>
                  </View>

                  <View
                    style={[
                      styles.infoItem,
                      { borderBottomColor: theme.colors.border },
                    ]}
                  >
                    <Text
                      style={[
                        styles.infoLabel,
                        { color: theme.colors.textSecondary },
                      ]}
                    >
                      Mint Round:
                    </Text>
                    <Text
                      style={[styles.infoValue, { color: theme.colors.text }]}
                    >
                      {formatDate(nft.mintRound)}
                    </Text>
                  </View>
                </>
              )}
              <View
                style={[
                  styles.infoItem,
                  { borderBottomColor: theme.colors.border },
                ]}
              >
                <Text
                  style={[
                    styles.infoLabel,
                    { color: theme.colors.textSecondary },
                  ]}
                >
                  Owner:
                </Text>
                <Text
                  style={[styles.infoValueMono, { color: theme.colors.text }]}
                  numberOfLines={1}
                >
                  {nft.owner}
                </Text>
              </View>

              {nft.metadataURI && (
                <View
                  style={[
                    styles.infoItem,
                    { borderBottomColor: theme.colors.border },
                  ]}
                >
                  <Text
                    style={[
                      styles.infoLabel,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    Metadata URI:
                  </Text>
                  <Text
                    style={[styles.infoValueMono, { color: theme.colors.text }]}
                    numberOfLines={2}
                  >
                    {nft.metadataURI}
                  </Text>
                </View>
              )}
            </View>

            {renderProperties()}
            {nft.asa?.source === 'pera' && nft.networkId && (
              <PeraAttribution
                explorerUrl={peraExplorerAssetUrl(
                  nft.networkId,
                  nft.asa.assetId
                )}
              />
            )}
          </GlassSurface>
        </Animated.ScrollView>
      </SafeAreaView>
    </NFTBackground>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  actionButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    flex: 1,
  },
  imageContainer: { margin: 20, borderRadius: 24, padding: 6 },
  nftImage: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: 18,
  },
  placeholderImage: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: 18,
    justifyContent: 'center',
    alignItems: 'center',
  },
  placeholderText: {
    marginTop: 8,
    fontSize: 16,
  },
  infoContainer: {
    marginHorizontal: 20,
    marginBottom: 20,
    borderRadius: 24,
    padding: 20,
  },
  nftName: {
    marginBottom: 8,
  },
  nftDescription: {
    fontSize: 16,
    lineHeight: 22,
    marginBottom: 20,
  },
  section: {
    marginBottom: 20,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '600',
    marginBottom: 12,
  },
  infoItem: {
    flexDirection: 'row',
    minHeight: 48,
    paddingVertical: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
  },
  infoLabel: {
    fontSize: 14,
    width: 100,
    fontWeight: '500',
  },
  copyButton: {
    flex: 1,
    minHeight: 44,
    minWidth: 44,
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
  },
  infoValue: {
    fontSize: 14,
    flex: 1,
    fontWeight: '500',
  },
  infoValueMono: {
    fontSize: 12,
    fontFamily: 'monospace',
    flex: 1,
  },
  propertiesContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  propertyItem: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    maxWidth: '100%',
    minWidth: 80,
  },
  propertyKey: {
    fontSize: 12,
    fontWeight: '500',
    marginBottom: 2,
  },
  propertyValue: {
    fontSize: 14,
    fontWeight: '600',
  },
});
