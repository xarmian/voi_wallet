import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { GlassSurface } from '@/components/common/GlassSurface';
import { NFTBackground } from '@/components/common/NFTBackground';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { hideSplashScreen } from '@/utils/splashController';

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

// Functional component wrapper to use hooks
function ErrorBoundaryContent({ error }: { error: Error | null }) {
  const styles = useThemedStyles(createStyles);

  return (
    <NFTBackground>
      <View style={styles.container}>
        <GlassSurface level={2} style={styles.card}>
          <View style={styles.tile}>
            <Ionicons
              name="alert-circle-outline"
              size={36}
              color={styles.error.color}
            />
          </View>
          <Text style={styles.title}>Something went wrong</Text>
          <Text style={styles.error}>{error?.message || 'Unknown error'}</Text>
          <Text style={styles.stack}>{error?.stack}</Text>
        </GlassSurface>
      </View>
    </NFTBackground>
  );
}

export default class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('ErrorBoundary caught an error:', error);
    console.error('Error info:', errorInfo);
    // Fail-safe for the cold-boot splash (F-48, TASK-182): a render throw on the
    // init path would otherwise leave the branded native splash overlay up,
    // hiding this fallback UI and trapping the user. hideSplashScreen() is
    // idempotent, so this is a no-op once the readiness owner has run.
    void hideSplashScreen();
  }

  render() {
    if (this.state.hasError) {
      return <ErrorBoundaryContent error={this.state.error} />;
    }

    return this.props.children;
  }
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      padding: theme.spacing.lg,
    },
    card: {
      alignItems: 'center',
      maxHeight: '100%',
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
    },
    tile: {
      backgroundColor: theme.colors.errorLight,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.sm,
      marginBottom: theme.spacing.md,
    },
    title: {
      ...theme.typography.heading2,
      marginBottom: theme.spacing.sm,
      color: theme.colors.text,
    },
    error: {
      fontSize: 16,
      color: theme.colors.error,
      textAlign: 'center',
      marginBottom: theme.spacing.sm,
    },
    stack: {
      flexShrink: 1,
      fontSize: 12,
      color: theme.colors.textMuted,
      fontFamily: 'monospace',
    },
  });
