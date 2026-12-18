import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassButton } from '@/components/common/GlassButton';
import { GlassSurface } from '@/components/common/GlassSurface';
import React, { useMemo } from 'react';
import { scopedNavigation } from '@/services/navigation/scopedNavigation';
import { View, Text, StyleSheet } from 'react-native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { Ionicons } from '@/components/common/Ionicons';
import { SafeAreaView } from 'react-native-safe-area-context';

import { RootStackParamList } from '@/navigation/AppNavigator';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';

type ErrorScreenNavigationProp = NativeStackNavigationProp<
  RootStackParamList,
  'WalletConnectError'
>;
type ErrorScreenRouteProp = RouteProp<RootStackParamList, 'WalletConnectError'>;

interface Props {
  navigation: ErrorScreenNavigationProp;
  route: ErrorScreenRouteProp;
}

export default function WalletConnectErrorScreen({ navigation, route }: Props) {
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const scoped = useMemo(
    () => scopedNavigation(navigation, route.key),
    [navigation, route.key]
  );
  const errorMessage = route.params?.error || 'Failed to connect';

  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          title="WalletConnect"
          showBackButton
          onBackPress={() => {
            if (navigation.canGoBack()) {
              scoped.goBack();
            } else {
              navigation.navigate('Main', { screen: 'Home' });
            }
          }}
        />
        <View style={styles.content}>
          <GlassSurface level={2} style={styles.panel}>
            <View style={styles.tile}>
              <Ionicons
                name="alert-circle"
                size={48}
                color={theme.colors.error}
              />
            </View>
            <Text style={[styles.title, { marginTop: 12 }]}>
              Connection error
            </Text>
            <Text style={styles.message}>{errorMessage}</Text>

            <GlassButton
              label="Close"
              variant="primary"
              style={styles.button}
              onPress={() => {
                if (navigation.canGoBack()) {
                  scoped.goBack();
                } else {
                  navigation.navigate('Main', { screen: 'Home' });
                }
              }}
            />
          </GlassSurface>
        </View>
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
      alignItems: 'center',
      justifyContent: 'center',
      padding: 24,
    },
    title: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      textAlign: 'center',
    },
    message: {
      marginTop: 8,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
    },
    panel: {
      padding: 24,
      alignItems: 'center',
      borderRadius: theme.borderRadius.xl,
    },
    tile: {
      backgroundColor: theme.colors.errorLight,
      padding: 12,
      borderRadius: theme.borderRadius.lg,
    },
    button: { marginTop: 24 },
  });
