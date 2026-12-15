import React, { useState, useCallback, useRef } from 'react';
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
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { MAX_MESSAGE_LENGTH } from '@/services/messaging/types';
import { BlurredContainer } from '@/components/common/BlurredContainer';
import { formatMessageFee, type MessageFee } from './messageFee';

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
  onSend: (content: string) => Promise<void | false>;
  isSending: boolean;
  /** Nothing can be sent until it is known. */
  fee: MessageFee;
  /** Not given while another retry on the screen covers the fee. */
  onRetryFee?: () => void;
  disabled?: boolean;
  onPropose?: () => void;
  onInfoPress?: () => void;
  placeholder?: string;
  limit?: { max: number; measure: (text: string) => number };
  feeNote?: string;
}

export default function MessageInput({
  onSend,
  isSending,
  fee,
  onRetryFee,
  disabled = false,
  onPropose,
  onInfoPress,
  placeholder,
  limit,
  feeNote,
}: MessageInputProps) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const [message, setMessage] = useState('');
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState(0);
  const inputRef = useRef<TextInputInstance>(null);

  const canSend =
    message.trim().length > 0 &&
    !isSending &&
    !disabled &&
    typeof fee === 'bigint';
  const remaining =
    (limit?.max ?? MAX_MESSAGE_LENGTH) -
    (limit ? limit.measure(message) : message.length);
  const isOverLimit = remaining < 0;
  const showCharCounter = remaining < 100;

  const handleSend = useCallback(async () => {
    if (!canSend || isOverLimit) return;

    const content = message.trim();
    setMessage('');
    setShowEmojiPicker(false);
    if ((await onSend(content)) === false && limit)
      setMessage((draft) => draft || message);
  }, [message, canSend, isOverLimit, onSend, limit]);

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
    <BlurredContainer style={styles.container} borderRadius={0}>
      {/* Fee notice */}
      <View style={[styles.feeNotice, limit && styles.noteRow]}>
        <Text style={[styles.feeText, limit && styles.note]}>
          {feeNote ??
            (fee === 'checking'
              ? 'Checking the message fee...'
              : fee === 'unavailable'
                ? "Couldn't check the message fee."
                : `Each message costs ${formatMessageFee(fee)}`)}
        </Text>
        {fee === 'unavailable' && onRetryFee && (
          <TouchableOpacity
            style={limit && styles.target}
            onPress={onRetryFee}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel="Try again"
          >
            <Text style={[styles.feeText, { color: theme.colors.primary }]}>
              Try again
            </Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={limit && styles.target}
          onPress={onInfoPress}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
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
      <View style={styles.inputRow}>
        {onPropose && (
          <TouchableOpacity
            style={[styles.emojiButton, styles.target]}
            accessibilityRole="button"
            accessibilityLabel="Propose"
            onPress={onPropose}
          >
            <Ionicons
              name="send-outline"
              size={23}
              color={theme.colors.primary}
            />
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={[styles.emojiButton, limit && styles.target]}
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
            limit && styles.groupInput,
            isOverLimit && styles.inputContainerError,
          ]}
        >
          <TextInput
            ref={inputRef}
            style={[styles.input, limit && styles.flexible]}
            placeholder={placeholder || 'Type a message...'}
            placeholderTextColor={theme.colors.textMuted}
            value={message}
            onChangeText={setMessage}
            onFocus={handleInputFocus}
            multiline
            maxLength={limit ? undefined : MAX_MESSAGE_LENGTH + 50} // Allow slight overage to show error
            editable={!disabled}
          />
          {showCharCounter && (
            <Text
              style={[
                styles.charCounter,
                isOverLimit && { color: theme.colors.error },
              ]}
            >
              {limit
                ? `${remaining} ${remaining === 1 ? 'byte' : 'bytes'} left`
                : `${message.length}/${MAX_MESSAGE_LENGTH}`}
            </Text>
          )}
        </View>

        <TouchableOpacity
          style={[
            styles.sendButton,
            limit && styles.target,
            {
              backgroundColor:
                canSend && !isOverLimit
                  ? theme.colors.primary
                  : theme.colors.surface,
            },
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
          {isSending ? (
            <ActivityIndicator size="small" color={theme.colors.textMuted} />
          ) : (
            <Ionicons
              name="send"
              size={20}
              color={
                canSend && !isOverLimit
                  ? theme.colors.buttonText
                  : theme.colors.textMuted
              }
            />
          )}
        </TouchableOpacity>
      </View>

      {/* Emoji Picker */}
      {showEmojiPicker && (
        <View
          style={[
            styles.emojiPicker,
            { backgroundColor: theme.colors.surface },
          ]}
        >
          {/* Category tabs */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={[styles.categoryTabs, limit && styles.groupTabs]}
            contentContainerStyle={styles.categoryTabsContent}
          >
            {EMOJI_CATEGORIES.map((category, index) => (
              <TouchableOpacity
                key={category.name}
                style={[
                  styles.categoryTab,
                  limit && styles.target,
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
                  style={[styles.emojiItem, limit && styles.target]}
                  onPress={() => handleEmojiPress(emoji)}
                  activeOpacity={0.6}
                >
                  <Text style={styles.emoji}>{emoji}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </ScrollView>
        </View>
      )}
    </BlurredContainer>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      paddingHorizontal: theme.spacing.md,
      paddingTop: theme.spacing.xs,
      paddingBottom: theme.spacing.md,
      borderTopWidth: 1,
      borderTopColor: theme.colors.border,
    },
    target: {
      minWidth: 44,
      minHeight: 44,
      justifyContent: 'center',
      alignItems: 'center',
    },
    noteRow: { paddingHorizontal: theme.spacing.md },
    note: { flexShrink: 1, textAlign: 'center', ...theme.typography.caption },
    groupInput: { maxHeight: undefined },
    flexible: { flexShrink: 1 },
    groupTabs: { maxHeight: undefined, flexGrow: 0 },
    feeNotice: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
      paddingBottom: theme.spacing.xs,
    },
    feeText: {
      fontSize: 11,
      color: theme.colors.textMuted,
    },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      gap: theme.spacing.xs,
    },
    emojiButton: {
      width: 36,
      height: 40,
      justifyContent: 'center',
      alignItems: 'center',
      marginBottom: 0,
    },
    inputContainer: {
      flex: 1,
      backgroundColor: theme.colors.surface + '80',
      borderRadius: 20,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: 10,
      minHeight: 40,
      maxHeight: 120,
      borderWidth: 1,
      borderColor: 'transparent',
      justifyContent: 'center',
    },
    inputContainerError: {
      borderColor: theme.colors.error,
    },
    input: {
      fontSize: 15,
      color: theme.colors.text,
      maxHeight: 100,
      paddingTop: 0,
      paddingBottom: 0,
      textAlignVertical: 'center',
    },
    charCounter: {
      fontSize: 10,
      color: theme.colors.textMuted,
      textAlign: 'right',
      marginTop: 2,
    },
    sendButton: {
      width: 40,
      height: 40,
      borderRadius: 20,
      justifyContent: 'center',
      alignItems: 'center',
      marginBottom: 0,
    },
    // Emoji picker styles
    emojiPicker: {
      marginTop: theme.spacing.sm,
      borderRadius: theme.borderRadius.md,
      overflow: 'hidden',
    },
    categoryTabs: {
      maxHeight: 36,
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
