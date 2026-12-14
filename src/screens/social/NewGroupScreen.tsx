import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, usePreventRemove } from '@react-navigation/native';
import { BlurredContainer } from '@/components/common/BlurredContainer';
import { GlassButton } from '@/components/common/GlassButton';
import { Ionicons } from '@/components/common/Ionicons';
import { NameSearchFailed } from '@/components/common/NameSearchFailed';
import UniversalHeader from '@/components/common/UniversalHeader';
import { groupStyles } from '@/components/social/GroupDetails';
import {
  formatMessageFee,
  type MessageFee,
} from '@/components/social/messageFee';
import type { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { creationNoteSize } from '@/services/messaging/groups/codec';
import { quoteCreation } from '@/services/messaging/groups/create';
import { cleanGroupName } from '@/services/messaging/groups/trust';
import {
  MAX_GROUP_MEMBERS,
  MAX_NAME_BYTES,
  MAX_NAME_CHARACTERS,
} from '@/services/messaging/groups/types';
import type { AccountMetadata } from '@/types/wallet';
import { GroupGate, type GroupNavigation } from './GroupRoute';
import { RecipientRow, RecipientSearchField } from './RecipientRow';
import { useGroupCreation } from './useGroupCreation';
import { limitCopy, useGroupMembers } from './useGroupMembers';
import { useRecipientSearch } from './useRecipientSearch';

export default function NewGroupScreen() {
  return (
    <GroupGate title="New group">
      {(account, ready) => <Draft account={account} ready={ready} />}
    </GroupGate>
  );
}

function Draft({
  account,
  ready,
}: {
  account: AccountMetadata;
  ready: boolean;
}) {
  const navigation = useNavigation<GroupNavigation>();
  const [details, setDetails] = useState(false);
  const [raw, setRaw] = useState('');
  const [edited, setEdited] = useState<number>();
  const members = useGroupMembers(account.address, ready);
  const search = useRecipientSearch();
  const { start, cancelBuild, leaving, opening, busy } = useGroupCreation(
    account,
    (error) => {
      members.mark(error);
      setDetails(false);
    }
  );
  const { top: safeTop } = useSafeAreaInsets();
  const n = members.accounts.length;
  const k = Math.min(edited ?? Math.floor(n / 2) + 1, n);
  const back = () => {
    cancelBuild();
    setDetails(false);
  };
  usePreventRemove(details && !leaving, ({ data }) => {
    if (data.action.type === 'GO_BACK' || data.action.type === 'POP') back();
    else navigation.dispatch(data.action);
  });
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const trimmed = raw.replace(/^ +| +$/g, '');
  const name = cleanGroupName(trimmed);
  const bytes = new TextEncoder().encode(trimmed).length;
  const chars = Array.from(trimmed).length;
  const tooLong = chars > MAX_NAME_CHARACTERS || bytes > MAX_NAME_BYTES;
  const valid = name.length > 0 && name === trimmed && !tooLong;
  return (
    <>
      <UniversalHeader
        title={details ? 'Group details' : 'New group'}
        showBackButton
        onBackPress={details ? back : () => navigation.goBack()}
        showAccountSelector={false}
      />
      <KeyboardAvoidingView
        style={styles.expand}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={safeTop}
      >
        {details ? (
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.content}
          >
            <BlurredContainer
              style={styles.card}
              borderRadius={theme.borderRadius.lg}
            >
              <Text style={styles.name}>Group name</Text>
              <TextInput
                accessibilityLabel="Group name"
                placeholder="Add a name"
                placeholderTextColor={theme.colors.textMuted}
                style={styles.input}
                value={raw}
                editable={!busy}
                onChangeText={setRaw}
                autoCorrect={false}
              />
              <Text style={styles.detail}>
                {chars} / {MAX_NAME_CHARACTERS}
              </Text>
              {raw !== '' && !valid && (
                <Text
                  accessibilityLiveRegion="polite"
                  style={styles.validation}
                >
                  {tooLong
                    ? 'This name is too long.'
                    : 'Use letters, numbers or emoji.'}
                </Text>
              )}
            </BlurredContainer>
            <BlurredContainer
              style={styles.card}
              borderRadius={theme.borderRadius.lg}
            >
              <Text style={styles.name}>How many must approve?</Text>
              <View style={styles.stepper}>
                <StepButton
                  increase={false}
                  disabled={busy || k === 1}
                  press={() => setEdited(k - 1)}
                />
                <Text style={styles.title}>{k}</Text>
                <StepButton
                  increase
                  disabled={busy || k === n}
                  press={() => setEdited(k + 1)}
                />
              </View>
              <Text
                style={styles.detail}
              >{`${k} of ${n} people must approve anything the group does with its funds. This can't be changed yet.`}</Text>
              {k === n && (
                <Text style={styles.warning}>
                  {
                    "Everyone must approve. If one person loses their key, the group's funds are locked for good."
                  }
                </Text>
              )}
              {k === 1 && (
                <Text style={styles.warning}>
                  Any one person can act for the group alone.
                </Text>
              )}
            </BlurredContainer>
            <Text style={styles.detail}>
              Everyone you invite can read this chat from the start, even before
              they join. Who is in the group is visible on the blockchain.
            </Text>
            <Text style={styles.warning}>
              {
                "Don't send funds to this group yet. The app can't move them out until a later update."
              }
            </Text>
            <Fee
              account={account.address}
              count={n}
              bytes={Math.min(MAX_NAME_BYTES, Math.max(1, bytes))}
            />
            <GlassButton
              label={
                opening ? 'Opening...' : busy ? 'Preparing...' : 'Create group'
              }
              disabled={!valid || !members.valid || busy || leaving}
              onPress={() =>
                void start({ name, threshold: k, members: members.accounts })
              }
            />
          </ScrollView>
        ) : (
          <Picker
            search={search}
            members={members}
            next={() => setDetails(true)}
            remove={members.remove}
          />
        )}
      </KeyboardAvoidingView>
    </>
  );
}

function StepButton({
  increase,
  disabled,
  press,
}: {
  increase: boolean;
  disabled: boolean;
  press: () => void;
}) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={
        increase ? 'Increase approvals' : 'Decrease approvals'
      }
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={styles.step}
      onPress={press}
    >
      <Ionicons
        name={increase ? 'add' : 'remove'}
        size={24}
        color={disabled ? theme.colors.textMuted : theme.colors.primary}
      />
    </TouchableOpacity>
  );
}

function Fee({
  account,
  count,
  bytes,
}: {
  account: string;
  count: number;
  bytes: number;
}) {
  const styles = useThemedStyles(createStyles);
  const [request, setRequest] = useState({ bytes });
  const [answer, setAnswer] = useState<{
    request: typeof request;
    fee: MessageFee;
  }>();
  const changed =
    creationNoteSize(count, request.bytes) !== creationNoteSize(count, bytes);
  useEffect(() => {
    if (!changed) return;
    const timer = setTimeout(() => setRequest({ bytes }), 350);
    return () => clearTimeout(timer);
  }, [changed, bytes]);
  useEffect(() => {
    let active = true;
    void quoteCreation(account, count, request.bytes).then(
      (fee) => {
        if (active) setAnswer({ request, fee });
      },
      () => {
        if (active) setAnswer({ request, fee: 'unavailable' });
      }
    );
    return () => {
      active = false;
    };
  }, [account, count, request]);
  const fee = !changed && answer?.request === request ? answer.fee : 'checking';
  if (fee === 'checking') return <ActivityIndicator />;
  if (fee === 'unavailable')
    return (
      <>
        <Text style={styles.muted}>{"Network fee: couldn't be checked."}</Text>
        <GlassButton
          label="Retry"
          variant="secondary"
          onPress={() => setRequest({ bytes })}
        />
      </>
    );
  return (
    <Text
      style={styles.muted}
    >{`Network fee: about ${formatMessageFee(fee)}.`}</Text>
  );
}

function Picker({
  search,
  members,
  next,
  remove,
}: {
  search: ReturnType<typeof useRecipientSearch>;
  members: ReturnType<typeof useGroupMembers>;
  next: () => void;
  remove: (address: string) => void;
}) {
  const styles = useThemedStyles(createStyles);
  const { theme } = useTheme();
  const navigation = useNavigation<GroupNavigation>();
  const { people, blocking, full } = members;
  const own = people[0].address;
  const options = search.searchResults.filter((o) => o.address !== own);
  const problem =
    blocking?.reason ??
    (blocking
      ? 'Checking chat keys...'
      : people.length === 1
        ? 'Choose at least one other person.'
        : full
          ? limitCopy
          : undefined);
  return (
    <>
      <RecipientSearchField search={search} />
      <ScrollView
        style={styles.expand}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
      >
        {people.length > 1 && (
          <View style={styles.chips}>
            {people.slice(1).map((person) => (
              <TouchableOpacity
                key={person.address}
                accessibilityRole="button"
                accessibilityLabel={`Remove ${person.name}`}
                accessibilityHint={
                  person.reason ?? (person.checking ? 'Checking' : 'Ready')
                }
                style={styles.chip}
                onPress={() => remove(person.address)}
              >
                {person.checking ? (
                  <ActivityIndicator size="small" />
                ) : (
                  <Ionicons
                    name={person.reason ? 'alert-circle' : 'checkmark-circle'}
                    size={18}
                    color={
                      person.reason ? theme.colors.error : theme.colors.primary
                    }
                  />
                )}
                <Text numberOfLines={1} style={styles.chipText}>
                  {person.name}
                </Text>
                <Ionicons name="close" size={18} color={theme.colors.text} />
              </TouchableOpacity>
            ))}
          </View>
        )}
        {!search.searchQuery.trim() && !!options.length && (
          <Text style={styles.section}>Friends</Text>
        )}
        {options.map((option) => {
          const person = people.find((p) => p.address === option.address);
          return (
            <RecipientRow
              group
              key={option.address}
              recipient={option}
              disabled={!person && full}
              status={
                person ? (person.checking ? 'Checking' : 'Ready') : undefined
              }
              reason={person?.reason}
              onPress={() =>
                person ? remove(person.address) : members.add(option)
              }
            />
          );
        })}
        {search.searchFailed ? (
          <NameSearchFailed onRetry={search.retrySearch} />
        ) : (
          !options.length &&
          search.searchQuery.trim().length > 1 &&
          !search.searchPending &&
          !search.isLoading && (
            <Text style={styles.muted}>
              No results found. Try an address or Envoi name.
            </Text>
          )
        )}
      </ScrollView>
      <View style={styles.footer}>
        {problem && (
          <ScrollView
            style={styles.notice}
            keyboardShouldPersistTaps="handled"
            key={problem}
            contentContainerStyle={styles.noticeContent}
          >
            <Text accessibilityLiveRegion="polite" style={styles.center}>
              {problem}
            </Text>
            {blocking?.error?.reason === 'failed' && (
              <GlassButton
                variant="secondary"
                label="Retry"
                onPress={() => members.retry(blocking.address)}
              />
            )}
            {blocking?.address === own &&
              blocking.error &&
              ['none', 'v1-only', 'out-of-date', 'unchecked'].includes(
                blocking.error.reason
              ) && (
                <GlassButton
                  variant="secondary"
                  label="Open Messages"
                  onPress={() => navigation.popTo('MessagesInbox')}
                />
              )}
          </ScrollView>
        )}
        <View style={styles.actionsRow}>
          <Text style={styles.detail}>
            {people.length} / {MAX_GROUP_MEMBERS}
          </Text>
          <View style={styles.expand}>
            <GlassButton
              label="Next"
              disabled={!members.valid}
              onPress={next}
            />
          </View>
        </View>
      </View>
    </>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    ...groupStyles(theme),
    card: { padding: theme.spacing.md, gap: theme.spacing.sm },
    input: {
      ...theme.typography.body,
      color: theme.colors.text,
      minHeight: 44,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    validation: { ...theme.typography.bodySmall, color: theme.colors.error },
    stepper: {
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: theme.spacing.xl,
    },
    step: {
      width: 44,
      height: 44,
      borderRadius: theme.borderRadius.pill,
      backgroundColor: theme.colors.primaryLight,
      justifyContent: 'center',
      alignItems: 'center',
    },
    list: { padding: theme.spacing.md },
    section: {
      ...theme.typography.caption,
      color: theme.colors.textMuted,
      fontWeight: '600',
      textTransform: 'uppercase',
      marginBottom: theme.spacing.sm,
    },
    chips: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      marginBottom: theme.spacing.md,
    },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 44,
      maxWidth: '100%',
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.primaryLight,
      gap: theme.spacing.xs,
      paddingHorizontal: theme.spacing.sm,
    },
    chipText: {
      ...theme.typography.bodySmall,
      color: theme.colors.text,
      flexShrink: 1,
    },
    footer: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
      padding: theme.spacing.md,
      gap: theme.spacing.sm,
      maxHeight: '50%',
    },
    notice: { flexGrow: 0, flexShrink: 1 },
    noticeContent: { gap: theme.spacing.sm },
    actionsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.md,
    },
  });
