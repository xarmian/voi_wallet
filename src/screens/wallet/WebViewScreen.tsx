import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import React from 'react';
import { NFTBackground } from '@/components/common/NFTBackground';
import UniversalHeader from '@/components/common/UniversalHeader';
import { StyleSheet, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@/components/common/Ionicons';
import { useRoute, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useTheme } from '@/contexts/ThemeContext';
import ThemedWebView from '@/components/common/ThemedWebView';
import { redactSensitiveForLog } from '@/utils/logRedaction';

interface WebViewRouteParams {
  url: string;
  title: string;
}

export default function WebViewScreen() {
  const tabBar = useTabBarLayout();
  const route = useRoute();
  const navigation = useNavigation<NativeStackNavigationProp<any>>();
  const { url, title } = route.params as WebViewRouteParams;
  const { theme } = useTheme();

  return (
    <NFTBackground>
      <SafeAreaView style={[styles.container, tabBar.aboveBar]} edges={['top']}>
        <UniversalHeader
          title={title}
          showBackButton
          backAccessibilityLabel="Go back"
          onBackPress={() => navigation.goBack()}
          showAccountSelector={false}
          rightAction={
            <TouchableOpacity
              style={styles.closeButton}
              onPress={() => navigation.goBack()}
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <Ionicons
                name="close"
                size={24}
                color={theme.colors.primaryDark}
              />
            </TouchableOpacity>
          }
        />

        <ThemedWebView
          source={{ uri: url }}
          style={styles.webview}
          loadingIcon="globe-outline"
          loadingText="Loading..."
          showLoadingOnlyOnce={true}
          onLoadError={(errorDescription) => {
            console.error(
              'WebView loading error:',
              redactSensitiveForLog(errorDescription)
            );
          }}
          showDefaultErrorAlert={false}
          onError={() => {
            // Go back on error
            navigation.goBack();
          }}
        />
      </SafeAreaView>
    </NFTBackground>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  closeButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  webview: {
    flex: 1,
  },
});
