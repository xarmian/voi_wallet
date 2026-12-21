import { spokenNames } from '@/utils/friendLabel';
import { MemberText } from '@/components/social/MemberText';
import { TabBarKeyboardSpacer } from '@/components/navigation/TabBarInsets';
import { ApprovalStepper } from './GroupProposalFields';
import React, { useEffect, useRef, useState } from 'react';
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
import { GlassSurface } from '@/components/common/GlassSurface';
import AccountAvatar from '@/components/account/AccountAvatar';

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
import { useWallpaperLabelStyle } from '@/hooks/useWallpaperLabelStyle';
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
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={safeTop}
      >
        {details ? (
          <>
            <ScrollView
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.content}
            >
              <GlassSurface level={2} style={styles.section}>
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
              </GlassSurface>
              <GlassSurface level={2} style={styles.section}>
                <Text style={styles.name}>How many must approve?</Text>
                <ApprovalStepper
                  k={k}
                  n={n}
                  setEdited={setEdited}
                  busy={busy}
                />
                <Text
                  style={styles.detail}
                >{`${k} of ${n} people must approve anything the group does with its funds. Members can change this later, if enough of them approve.`}</Text>
                {k === n && (
                  <GroupWarning>
                    {
                      "Everyone must approve. If one person loses their key, the group's funds are locked for good."
                    }
                  </GroupWarning>
                )}
                {k === 1 && (
                  <GroupWarning>
                    Any one person can act for the group alone.
                  </GroupWarning>
                )}
              </GlassSurface>
              <Text style={styles.detail}>
                Everyone you invite can read this chat from the start, even
                before they join. Who is in the group is visible on the
                blockchain.
              </Text>
              <GroupWarning>
                {'Funds in a group move only when enough members approve.'}
              </GroupWarning>
              <Fee
                account={account.address}
                count={n}
                bytes={Math.min(MAX_NAME_BYTES, Math.max(1, bytes))}
              />
            </ScrollView>
            <View testID="new-group-footer" style={styles.footer}>
              <GlassButton
                label={
                  opening
                    ? 'Opening...'
                    : busy
                      ? 'Preparing...'
                      : 'Create group'
                }
                disabled={!valid || !members.valid || busy || leaving}
                onPress={() =>
                  void start({ name, threshold: k, members: members.accounts })
                }
              />
            </View>
            <TabBarKeyboardSpacer />
          </>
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
  const labelStyle = useWallpaperLabelStyle();
  const { theme } = useTheme();
  const navigation = useNavigation<GroupNavigation>();
  const { people, blocking, full } = members;
  const scrollRef = useRef<React.ElementRef<typeof ScrollView>>(null);
  const query = search.searchQuery.trim();
  useEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [query]);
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
  const results = (
    <>
      {options.map((option, index) => {
        const person = people.find((p) => p.address === option.address);
        return (
          <RecipientRow
            first={index === 0}
            last={index === options.length - 1}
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
        query.length > 1 &&
        !search.searchPending &&
        !search.isLoading && (
          <Text style={styles.muted}>
            No results found. Try an address or Envoi name.
          </Text>
        )
      )}
    </>
  );
  return (
    <>
      <RecipientSearchField search={search} />
      <ScrollView
        ref={scrollRef}
        style={styles.expand}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
      >
        {!!query && results}
        {people.length > 1 && (
          <View style={styles.chips}>
            {people.slice(1).map((person) => (
              <TouchableOpacity
                key={person.address}
                accessibilityRole="button"
                accessibilityLabel={`Remove ${spokenNames(person.name)}`}
                accessibilityHint={
                  person.reason
                    ? spokenNames(person.reason)
                    : person.checking
                      ? 'Checking'
                      : 'Ready'
                }
                style={styles.chipTarget}
                onPress={() => remove(person.address)}
              >
                <GlassSurface level={1} noBlur style={styles.chip}>
                  <AccountAvatar
                    address={person.address}
                    size={24}
                    showActiveIndicator={false}
                    showRekeyIndicator={false}
                    useEnvoiAvatar={false}
                  />
                  {person.checking ? (
                    <ActivityIndicator size="small" />
                  ) : (
                    <Ionicons
                      name={person.reason ? 'alert-circle' : 'checkmark-circle'}
                      size={18}
                      color={
                        person.reason
                          ? theme.colors.error
                          : theme.colors.primary
                      }
                    />
                  )}
                  <Text style={styles.chipText}>{person.name}</Text>
                  <Ionicons name="close" size={18} color={theme.colors.text} />
                </GlassSurface>
              </TouchableOpacity>
            ))}
          </View>
        )}
        {!query && !!options.length && (
          <Text style={[styles.sectionLabel, labelStyle]}>Friends</Text>
        )}
        {!query && results}
      </ScrollView>
      <View style={[styles.footer, styles.pickerFooter]}>
        {problem && (
          <ScrollView
            style={styles.notice}
            keyboardShouldPersistTaps="handled"
            key={problem}
            contentContainerStyle={styles.noticeContent}
          >
            <GlassSurface level={2} style={styles.banner}>
              <MemberText
                accessibilityLiveRegion="polite"
                style={styles.center}
              >
                {problem}
              </MemberText>
            </GlassSurface>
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
      <TabBarKeyboardSpacer />
    </>
  );
}

function GroupWarning({ children }: { children: React.ReactNode }) {
  const styles = useThemedStyles(createStyles);
  return (
    <GlassSurface level={2} style={styles.banner}>
      <View style={styles.row}>
        <Ionicons
          name="warning-outline"
          color={styles.bannerText.color}
          size={20}
        />
        <Text style={styles.bannerText}>{children}</Text>
      </View>
    </GlassSurface>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    ...groupStyles(theme),
    validation: { ...theme.typography.bodySmall, color: theme.colors.error },
    list: { padding: theme.spacing.md },
    sectionLabel: {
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
    chipTarget: { maxWidth: '100%', minHeight: 44, minWidth: 44 },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 44,
      maxWidth: '100%',
      borderRadius: theme.borderRadius.pill,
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
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
    pickerFooter: {
      paddingVertical: theme.spacing.md,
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
