/**
 * Slippage Settings Modal
 * Allows users to configure slippage tolerance for swaps
 */

import { columnStyle } from '@/constants/layout';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import { useMotion } from '@/hooks/useMotion';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import { GlassButton } from '@/components/common/GlassButton';
import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  StyleSheet,
  TouchableWithoutFeedback,
  Animated,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { AppModal } from '@/components/common/AppModal';
import { Ionicons } from '@/components/common/Ionicons';
import { Theme } from '../../constants/themes';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { sanitizeAmountInput } from '@/utils/bigint';

const SLIPPAGE_STORAGE_KEY = '@voi_wallet_slippage_tolerance';
const PRESET_SLIPPAGES = [0.5, 1, 2, 3];
const DEFAULT_SLIPPAGE = 1.0;
const MAX_SLIPPAGE = 50;

interface SlippageSettingsModalProps {
  visible: boolean;
  currentSlippage: number;
  onClose: () => void;
  onSave: (slippage: number) => void;
}

export const SlippageSettingsModal: React.FC<SlippageSettingsModalProps> = ({
  visible,
  currentSlippage,
  onClose,
  onSave,
}) => {
  const styles = useThemedStyles(createStyles);
  const themeColors = useThemeColors();

  const [selectedSlippage, setSelectedSlippage] =
    useState<number>(currentSlippage);
  const [customSlippage, setCustomSlippage] = useState<string>('');
  const [isCustom, setIsCustom] = useState<boolean>(false);
  const { reduced } = useMotion();
  const [slideAnim] = useState(new Animated.Value(0));
  // The lock cover hides the Modal without closing it. The entrance follows
  // both, so it plays again after unlock.
  const covered = useCoverPaused();
  const shown = visible && !covered;

  // Seed the slippage selection the moment the modal transitions to visible (or
  // its currentSlippage changes while open) by adjusting state during render off
  // a tracked previous value — the React-canonical replacement for the old
  // reset-in-effect. Resets at the same logical moment the effect did, without
  // the extra post-paint render pass. The open/close animation stays in the
  // effect below (imperative, not derivable).
  const [prevSlippageKey, setPrevSlippageKey] = useState<string | null>(null);
  const slippageKey = visible ? `open:${currentSlippage}` : null;
  if (slippageKey !== null && slippageKey !== prevSlippageKey) {
    setPrevSlippageKey(slippageKey);
    setSelectedSlippage(currentSlippage);
    const isPreset = PRESET_SLIPPAGES.includes(currentSlippage);
    setIsCustom(!isPreset);
    setCustomSlippage(isPreset ? '' : currentSlippage.toString());
  } else if (slippageKey === null && prevSlippageKey !== null) {
    setPrevSlippageKey(null);
  }

  useEffect(() => {
    if (shown) {
      Animated.spring(slideAnim, {
        toValue: 1,
        useNativeDriver: true,
        tension: 65,
        friction: 11,
      }).start();
    } else {
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: 200,
        useNativeDriver: true,
      }).start();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- open/close animation keyed on shown; slideAnim is a stable Animated ref that never changes identity.
  }, [shown]);

  const handlePresetSelect = (slippage: number) => {
    setSelectedSlippage(slippage);
    setIsCustom(false);
    setCustomSlippage('');
  };

  const handleCustomSlippageChange = (text: string) => {
    const sanitized = sanitizeAmountInput(text);
    if (sanitized === null) return;
    setCustomSlippage(sanitized);
    setIsCustom(true);
  };

  const percentage = isCustom ? Number(customSlippage) : selectedSlippage;
  const slippageToSave =
    Number.isFinite(percentage) && percentage > 0 && percentage <= MAX_SLIPPAGE
      ? percentage
      : null;

  const handleSave = async () => {
    if (slippageToSave === null) return;
    try {
      await AsyncStorage.setItem(
        SLIPPAGE_STORAGE_KEY,
        slippageToSave.toString()
      );
      onSave(slippageToSave);
      onClose();
    } catch (error) {
      console.error('Error saving slippage preference:', error);
      onSave(slippageToSave);
      onClose();
    }
  };

  const getWarningMessage = (): string | null => {
    if (isCustom && percentage > MAX_SLIPPAGE) {
      return `Slippage tolerance can be at most ${MAX_SLIPPAGE}%`;
    }
    if (slippageToSave === null) return null;
    if (slippageToSave < 0.1) {
      return 'Your transaction may fail due to low slippage tolerance';
    }
    if (slippageToSave > 5) {
      return 'High slippage tolerance may result in unfavorable rates';
    }
    return null;
  };
  const warningMessage = getWarningMessage();

  const translateY = slideAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [600, 0],
  });

  return (
    <AppModal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      onLink={onClose}
    >
      <KeyboardAvoidingView
        style={styles.keyboardView}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <TouchableWithoutFeedback onPress={onClose} accessible={false}>
          <View style={styles.overlay}>
            <TouchableWithoutFeedback accessible={false}>
              <Animated.View
                style={[
                  styles.modalContainer,
                  !reduced && { transform: [{ translateY }] },
                ]}
              >
                {/* Header */}
                <View style={styles.header}>
                  <Text style={styles.title}>Slippage Tolerance</Text>
                  <TouchableOpacity
                    onPress={onClose}
                    style={styles.closeButton}
                    accessibilityRole="button"
                    accessibilityLabel="Close"
                  >
                    <Ionicons name="close" size={24} color={themeColors.text} />
                  </TouchableOpacity>
                </View>

                <ScrollView
                  keyboardShouldPersistTaps="handled"
                  style={styles.content}
                >
                  {/* Info */}
                  <Text style={styles.description}>
                    Slippage is the difference between the expected price and
                    the executed price.
                  </Text>

                  {/* Preset Options */}
                  <View style={styles.presetsContainer}>
                    {PRESET_SLIPPAGES.map((slippage) => (
                      <TouchableOpacity
                        key={slippage}
                        style={[
                          styles.presetButton,
                          !isCustom &&
                            selectedSlippage === slippage &&
                            styles.presetButtonActive,
                        ]}
                        onPress={() => handlePresetSelect(slippage)}
                      >
                        <Text
                          style={[
                            styles.presetText,
                            !isCustom &&
                              selectedSlippage === slippage &&
                              styles.presetTextActive,
                          ]}
                        >
                          {slippage}%
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>

                  {/* Custom Input */}
                  <View style={styles.customContainer}>
                    <Text style={styles.customLabel}>Custom</Text>
                    <View
                      style={[
                        styles.customInputContainer,
                        isCustom && styles.customInputActive,
                      ]}
                    >
                      <TextInput
                        style={styles.customInput}
                        value={customSlippage}
                        onChangeText={handleCustomSlippageChange}
                        placeholder="0.0"
                        placeholderTextColor={themeColors.textMuted}
                        keyboardType="decimal-pad"
                        maxLength={5}
                      />
                      <Text style={styles.percentSign}>%</Text>
                    </View>
                  </View>

                  {/* Warning Message */}
                  {warningMessage && (
                    <NoticeSurface
                      tone="warning"
                      style={styles.warningContainer}
                    >
                      <Ionicons
                        name="warning"
                        size={16}
                        color={themeColors.warning}
                      />
                      <Text style={styles.warningText}>{warningMessage}</Text>
                    </NoticeSurface>
                  )}

                  {/* Save Button */}
                  <GlassButton
                    label="Save Settings"
                    variant="primary"
                    size="lg"
                    onPress={handleSave}
                    disabled={slippageToSave === null}
                    style={slippageToSave === null && styles.saveButtonDisabled}
                    labelStyle={
                      slippageToSave === null && styles.saveButtonTextDisabled
                    }
                  />
                </ScrollView>
              </Animated.View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </KeyboardAvoidingView>
    </AppModal>
  );
};

export const getStoredSlippage = async (): Promise<number> => {
  try {
    const stored = await AsyncStorage.getItem(SLIPPAGE_STORAGE_KEY);
    if (stored) {
      const value = parseFloat(stored);
      if (!isNaN(value) && value > 0 && value <= MAX_SLIPPAGE) {
        return value;
      }
    }
  } catch (error) {
    console.error('Error loading slippage preference:', error);
  }
  return DEFAULT_SLIPPAGE;
};

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    keyboardView: { flex: 1 },
    overlay: {
      flex: 1,
      backgroundColor: theme.colors.overlay,
      justifyContent: 'flex-end',
    },
    modalContainer: {
      ...columnStyle,
      backgroundColor: theme.colors.modalBackground,
      borderTopLeftRadius: theme.borderRadius.xxl,
      borderTopRightRadius: theme.borderRadius.xxl,
      paddingHorizontal: theme.spacing.md,
      paddingTop: theme.spacing.lg,
      paddingBottom: theme.spacing.xl,
      maxHeight: '95%',
      borderWidth: 1,
      borderColor: theme.glassLevels[3].border,
      ...theme.shadows.lg,
    },
    content: { flexShrink: 1 },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: theme.spacing.md,
    },
    title: {
      ...theme.typography.heading2,
      flexShrink: 1,
      color: theme.colors.text,
    },
    closeButton: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.surfaceAlt,
      borderRadius: theme.borderRadius.pill,
    },
    description: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginBottom: theme.spacing.lg,
      lineHeight: theme.typography.body.lineHeight,
    },
    presetsContainer: {
      flexWrap: 'wrap',
      flexDirection: 'row',
      gap: theme.spacing.sm,
      marginBottom: theme.spacing.lg,
    },
    presetButton: {
      minHeight: 44,
      justifyContent: 'center',
      flexGrow: 1,
      flexBasis: 56,
      paddingVertical: theme.spacing.md,
      paddingHorizontal: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.surfaceAlt,
      borderWidth: 1,
      borderColor: theme.colors.inputBorder,
      alignItems: 'center',
    },
    presetButtonActive: {
      backgroundColor: theme.colors.primaryLight,
      borderColor: theme.colors.primary,
    },
    presetText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    presetTextActive: {
      color: theme.colors.primaryDark,
    },
    customContainer: {
      marginBottom: theme.spacing.lg,
    },
    customLabel: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
    },
    customInputContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.colors.surfaceAlt,
      borderRadius: theme.borderRadius.lg,
      paddingHorizontal: theme.spacing.md,
      borderWidth: 1,
      borderColor: theme.colors.inputBorder,
    },
    customInputActive: {
      backgroundColor: theme.colors.primaryLight,
      borderColor: theme.colors.primary,
    },
    customInput: {
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      paddingVertical: theme.spacing.md,
    },
    percentSign: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.textSecondary,
      marginLeft: theme.spacing.xs,
    },
    warningContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      marginBottom: theme.spacing.lg,
      gap: theme.spacing.sm,
    },
    warningText: {
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.warning,
      lineHeight: theme.typography.body.lineHeight,
    },
    saveButtonDisabled: {
      backgroundColor: theme.colors.disabled,
      shadowOpacity: 0,
      elevation: 0,
    },
    saveButtonTextDisabled: { color: theme.colors.textMuted },
  });
