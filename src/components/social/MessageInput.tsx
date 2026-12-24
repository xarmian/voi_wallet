import { MemberText } from '@/components/social/MemberText';
import React, { useState, useCallback, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  Keyboard,
  type TextInputInstance,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { useEnlargedText } from '@/hooks/useEnlargedText';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { MAX_MESSAGE_BYTES } from '@/services/messaging/types';
import { LinearGradient } from 'expo-linear-gradient';
import { GlassSurface } from '@/components/common/GlassSurface';
import { ChromeGlass } from '@/components/common/ChromeGlass';
import {
  PILL_PADDING,
  TAB_BAR_CONTENT_HEIGHT,
} from '@/components/navigation/tabBarGeometry';
import { formatMessageFee, type MessageFee } from './messageFee';

const pillRadius = TAB_BAR_CONTENT_HEIGHT / 2 + PILL_PADDING;

// Cap the fee and retry link so an 18 pt group fee takes about three lines at 375 pt wide.
export const FEE_LINE_MAX_FONT_SCALE = 1.5;
// Cap the field, placeholder, and counter at a 30 pt input font size.
export const COMPOSER_MAX_FONT_SCALE = 2;

// Common emojis organized by category
const EMOJI_CATEGORIES = [
  {
    name: 'Smileys',
    emojis: [
      '😀',
      '😃',
      '😄',
      '😁',
      '😅',
      '😂',
      '🤣',
      '😊',
      '😇',
      '🙂',
      '😉',
      '😌',
      '😍',
      '🥰',
      '😘',
      '😋',
      '😜',
      '🤪',
      '😎',
      '🤩',
      '🥳',
      '😏',
      '😒',
      '🙄',
      '😬',
      '😮',
      '😯',
      '😲',
      '😳',
      '🥺',
      '😢',
      '😭',
      '😤',
      '😡',
      '🤯',
      '😱',
      '🤗',
      '🤔',
      '🤫',
      '🤭',
    ],
  },
  {
    name: 'Gestures',
    emojis: [
      '👍',
      '👎',
      '👌',
      '✌️',
      '🤞',
      '🤟',
      '🤘',
      '🤙',
      '👈',
      '👉',
      '👆',
      '👇',
      '☝️',
      '👋',
      '🤚',
      '🖐️',
      '✋',
      '🖖',
      '👏',
      '🙌',
      '🤲',
      '🤝',
      '🙏',
      '💪',
      '🦾',
      '🖕',
    ],
  },
  {
    name: 'Hearts',
    emojis: [
      '❤️',
      '🧡',
      '💛',
      '💚',
      '💙',
      '💜',
      '🖤',
      '🤍',
      '🤎',
      '💔',
      '❣️',
      '💕',
      '💞',
      '💓',
      '💗',
      '💖',
      '💘',
      '💝',
      '💟',
    ],
  },
  {
    name: 'Objects',
    emojis: [
      '🎉',
      '🎊',
      '🎁',
      '🎈',
      '✨',
      '🌟',
      '⭐',
      '💫',
      '🔥',
      '💯',
      '💰',
      '💎',
      '🏆',
      '🎯',
      '🚀',
      '💡',
      '📱',
      '💻',
      '🎮',
      '🎵',
      '🎶',
      '📸',
      '🎬',
      '📚',
      '✈️',
      '🌍',
    ],
  },
  {
    name: 'Food',
    emojis: [
      '🍕',
      '🍔',
      '🍟',
      '🌭',
      '🍿',
      '🧀',
      '🥚',
      '🍳',
      '🥓',
      '🥐',
      '🍞',
      '🥖',
      '🥨',
      '🥯',
      '🥞',
      '🧇',
      '🧁',
      '🍰',
      '🎂',
      '🍩',
      '🍪',
      '🍫',
      '🍬',
      '☕',
      '🍺',
      '🍷',
    ],
  },
  {
    name: 'Animals',
    emojis: [
      '🐶',
      '🐱',
      '🐭',
      '🐹',
      '🐰',
      '🦊',
      '🐻',
      '🐼',
      '🐨',
      '🐯',
      '🦁',
      '🐮',
      '🐷',
      '🐸',
      '🐵',
      '🐔',
      '🐧',
      '🐦',
      '🐤',
      '🦄',
      '🐝',
      '🦋',
      '🐌',
      '🐙',
      '🦀',
      '🐠',
    ],
  },
];

interface MessageInputProps {
  /** False when no message was made of the text. An empty composer gets it back. */
  onSend: (content: string) => Promise<void | false>;
  isSending: boolean;
  /** Nothing can be sent until it is known. */
  fee: MessageFee;
  feeFor?: (text: string) => bigint;
  /** Not given while another retry on the screen covers the fee. */
  onRetryFee?: () => void;
  disabled?: boolean;
  onInfoPress?: () => void;
  placeholder?: string;
  limit?: { max: number; measure: (text: string) => number };
  feeNote?: string;
}

export default function MessageInput({
  onSend,
  isSending,
  fee,
  feeFor,
  onRetryFee,
  disabled = false,
  onInfoPress,
  placeholder,
  limit,
  feeNote,
}: MessageInputProps) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const enlarged = useEnlargedText();
  const [message, setMessage] = useState('');
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState(0);
  const inputRef = useRef<TextInputInstance>(null);

  const feeNotice = useMemo(() => {
    if (feeNote !== undefined) return feeNote;
    if (fee === 'checking') return 'Checking the message fee...';
    if (fee === 'unavailable') return "Couldn't check the message fee.";
    const draftFee = feeFor?.(message) ?? fee;
    return draftFee > fee
      ? `This message costs ${formatMessageFee(draftFee)}`
      : `Each message costs ${formatMessageFee(fee)}`;
  }, [fee, feeNote, feeFor, message]);

  const canSend =
    message.trim().length > 0 &&
    !isSending &&
    !disabled &&
    typeof fee === 'bigint';
  const remaining = limit
    ? limit.max - limit.measure(message)
    : MAX_MESSAGE_BYTES - new TextEncoder().encode(message).length;
  const isOverLimit = remaining < 0;
  const showCharCounter = remaining < 100;

  const handleSend = useCallback(async () => {
    if (!canSend || isOverLimit) return;

    const content = message.trim();
    setMessage('');
    setShowEmojiPicker(false);
    if ((await onSend(content)) === false)
      setMessage((draft) => draft || message);
  }, [message, canSend, isOverLimit, onSend]);

  const handleEmojiPress = useCallback((emoji: string) => {
    setMessage((prev) => prev + emoji);
  }, []);

  const toggleEmojiPicker = useCallback(() => {
    if (showEmojiPicker) {
      setShowEmojiPicker(false);
      inputRef.current?.focus();
    } else {
      Keyboard.dismiss();
      setShowEmojiPicker(true);
    }
  }, [showEmojiPicker]);

  const handleInputFocus = useCallback(() => {
    setShowEmojiPicker(false);
  }, []);

  return (
    <View style={styles.container}>
      {/* Emoji Picker */}
      {showEmojiPicker && (
        <GlassSurface level={2} style={styles.emojiPicker}>
          {/* Category tabs */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.categoryTabs}
            contentContainerStyle={styles.categoryTabsContent}
          >
            {EMOJI_CATEGORIES.map((category, index) => (
              <TouchableOpacity
                key={category.name}
                style={[
                  styles.categoryTab,
                  styles.target,
                  selectedCategory === index && {
                    backgroundColor: theme.colors.primary + '20',
                    borderColor: theme.colors.primary,
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel={category.name}
                onPress={() => setSelectedCategory(index)}
              >
                <Text
                  style={[
                    styles.categoryTabText,
                    {
                      color:
                        selectedCategory === index
                          ? theme.colors.primary
                          : theme.colors.textMuted,
                    },
                  ]}
                >
                  {category.name}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {/* Emoji grid */}
          <ScrollView
            style={styles.emojiGrid}
            contentContainerStyle={styles.emojiGridContent}
            showsVerticalScrollIndicator={false}
          >
            <View style={styles.emojiRow}>
              {EMOJI_CATEGORIES[selectedCategory].emojis.map((emoji, index) => (
                <TouchableOpacity
                  key={`${emoji}-${index}`}
                  accessibilityRole="button"
                  accessibilityLabel={emoji}
                  style={[styles.emojiItem, styles.target]}
                  onPress={() => handleEmojiPress(emoji)}
                  activeOpacity={0.6}
                >
                  <Text style={styles.emoji}>{emoji}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </ScrollView>
        </GlassSurface>
      )}

      {/* Fee notice */}
      <View style={styles.feeNotice}>
        <MemberText
          style={[styles.feeText, limit && theme.typography.caption]}
          maxFontSizeMultiplier={enlarged ? FEE_LINE_MAX_FONT_SCALE : undefined}
        >
          {feeNotice}
        </MemberText>
        {fee === 'unavailable' && onRetryFee && (
          <TouchableOpacity
            style={styles.target}
            onPress={onRetryFee}
            accessibilityRole="button"
            accessibilityLabel="Try again"
          >
            <Text
              style={[styles.feeText, { color: theme.colors.primaryDark }]}
              maxFontSizeMultiplier={
                enlarged ? FEE_LINE_MAX_FONT_SCALE : undefined
              }
            >
              Try again
            </Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={styles.target}
          onPress={onInfoPress}
          accessibilityRole="button"
          accessibilityLabel="Show messaging info"
        >
          <Ionicons
            name="information-circle-outline"
            size={16}
            color={theme.colors.textMuted}
          />
        </TouchableOpacity>
      </View>

      {/* Input row */}
      <View style={styles.inputShadow}>
        <ChromeGlass level={3} solidWithoutBlur style={styles.inputRow}>
          <TouchableOpacity
            style={styles.target}
            onPress={toggleEmojiPicker}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={
              showEmojiPicker ? 'Show keyboard' : 'Show emoji picker'
            }
          >
            <Ionicons
              name={showEmojiPicker ? 'keypad' : 'happy-outline'}
              size={24}
              color={
                showEmojiPicker ? theme.colors.primary : theme.colors.textMuted
              }
            />
          </TouchableOpacity>

          <View
            style={[
              styles.inputContainer,
              isOverLimit && styles.inputContainerError,
            ]}
          >
            <TextInput
              ref={inputRef}
              style={styles.input}
              maxFontSizeMultiplier={
                enlarged ? COMPOSER_MAX_FONT_SCALE : undefined
              }
              placeholder={placeholder || 'Type a message...'}
              placeholderTextColor={theme.colors.textMuted}
              value={message}
              onChangeText={setMessage}
              onFocus={handleInputFocus}
              multiline
              maxLength={limit ? undefined : MAX_MESSAGE_BYTES + 50} // Allow slight overage to show error
              editable={!disabled}
            />
            {showCharCounter && (
              <Text
                style={[
                  styles.charCounter,
                  isOverLimit && { color: theme.colors.error },
                ]}
                maxFontSizeMultiplier={
                  enlarged ? COMPOSER_MAX_FONT_SCALE : undefined
                }
              >
                {`${remaining} ${remaining === 1 ? 'byte' : 'bytes'} left`}
              </Text>
            )}
          </View>

          <TouchableOpacity
            style={[
              styles.sendButton,
              styles.target,
              (!canSend || isOverLimit) && styles.dim,
            ]}
            onPress={handleSend}
            disabled={!canSend || isOverLimit}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Send message"
            accessibilityHint={
              limit && typeof fee === 'bigint'
                ? (feeNote ?? `Each message costs ${formatMessageFee(fee)}`)
                : undefined
            }
            accessibilityState={{
              busy: isSending,
              disabled: !canSend || isOverLimit,
            }}
          >
            <LinearGradient
              colors={theme.gradients.chat}
              style={StyleSheet.absoluteFill}
              pointerEvents="none"
            />
            {isSending ? (
              <ActivityIndicator size="small" color={theme.colors.buttonText} />
            ) : (
              <Ionicons
                name="arrow-up"
                size={24}
                color={theme.colors.buttonText}
              />
            )}
          </TouchableOpacity>
        </ChromeGlass>
      </View>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: { marginHorizontal: 16, marginBottom: 8 },
    target: {
      minWidth: 44,
      minHeight: 44,
      justifyContent: 'center',
      alignItems: 'center',
    },
    feeNotice: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.xs,
    },
    feeText: {
      flexShrink: 1,
      textAlign: 'center',
      fontSize: 11,
      color: theme.colors.textSecondary,
    },
    inputShadow: {
      borderRadius: pillRadius,
      ...theme.shadows.lg,
    },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 58,
      borderRadius: pillRadius,
      borderWidth: 1,
      borderColor: theme.glassLevels[3].border,
      padding: 5,
      paddingLeft: 19,
      overflow: 'hidden',
      gap: theme.spacing.xs,
    },
    inputContainer: {
      flex: 1,
      borderRadius: theme.borderRadius.md,
      borderWidth: 1,
      borderColor: 'transparent',
      justifyContent: 'center',
    },
    inputContainerError: {
      borderColor: theme.colors.error,
    },
    input: {
      flexShrink: 1,
      minHeight: 44,
      fontSize: 15,
      lineHeight: 20,
      color: theme.colors.text,
      maxHeight: 100,
      paddingVertical: 12,
      includeFontPadding: false,
      textAlignVertical: 'center',
    },
    charCounter: {
      fontSize: 10,
      color: theme.colors.textMuted,
      textAlign: 'right',
      marginTop: 2,
    },
    dim: { opacity: 0.45 },
    sendButton: {
      width: 46,
      height: 46,
      borderRadius: 23,
      overflow: 'hidden',
    },
    // Emoji picker styles
    emojiPicker: {
      marginBottom: theme.spacing.sm,
      borderRadius: theme.borderRadius.md,
      overflow: 'hidden',
    },
    categoryTabs: {
      flexGrow: 0,
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
    },
    categoryTabsContent: {
      paddingHorizontal: theme.spacing.xs,
      gap: theme.spacing.xs,
    },
    categoryTab: {
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: theme.spacing.xs,
      borderRadius: theme.borderRadius.sm,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    categoryTabText: {
      fontSize: 12,
      fontWeight: '500',
    },
    emojiGrid: {
      maxHeight: 180,
    },
    emojiGridContent: {
      padding: theme.spacing.sm,
    },
    emojiRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
    },
    emojiItem: {
      width: '12.5%', // 8 emojis per row
      aspectRatio: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    emoji: {
      fontSize: 24,
    },
  });
