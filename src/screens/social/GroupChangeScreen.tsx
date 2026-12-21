import { spokenNames } from '@/utils/friendLabel';
import { MemberText } from '@/components/social/MemberText';
import { TabBarKeyboardSpacer } from '@/components/navigation/TabBarInsets';
import { SocialRowButton } from '@/components/social/SocialListRow';
import { GlassSurface } from '@/components/common/GlassSurface';
import React, { useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import UniversalHeader from '@/components/common/UniversalHeader';
import { GlassButton } from '@/components/common/GlassButton';
import NetworkBadge from '@/components/network/NetworkBadge';
import { groupStyles } from '@/components/social/GroupDetails';
import type { Theme } from '@/constants/themes';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import {
  GroupRoute,
  type GroupNavigation,
  type GroupProps,
} from './GroupRoute';
import { ApprovalStepper, ProposalFields } from './GroupProposalFields';
import { useGroupChange } from './useGroupChange';
import { useRecipientSearch } from './useRecipientSearch';
import { RecipientRow, RecipientSearchField } from './RecipientRow';
import { voi } from './useGroupProposals';
import { MAX_GROUP_MEMBERS } from '@/services/messaging/groups/types';
import { everyoneWarning } from '@/components/social/ChangeLines';

export default function GroupChangeScreen() {
  return <GroupRoute title="Change members" screen={ChangeMembers} />;
}

function ChangeMembers(props: GroupProps) {
  const styles = useThemedStyles(createStyles);
  const { top } = useSafeAreaInsets();
  const navigation = useNavigation<GroupNavigation>();
  const form = useGroupChange(props);
  const { current, additions, name, k, n, full, busy } = form;
  const [adding, setAdding] = useState(false);
  const search = useRecipientSearch();
  const options = search.searchResults.filter(
    (o) =>
      !current?.members.some((m) => m.account === o.address) &&
      !additions.accounts.includes(o.address)
  );
  return (
    <>
      <UniversalHeader
        title="Change members"
        showBackButton
        showAccountSelector={false}
        onBackPress={() => navigation.goBack()}
        rightAction={<NetworkBadge compact />}
      />
      <KeyboardAvoidingView
        style={styles.expand}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={top}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          {form.waitingChange && (
            <Text style={styles.warning}>
              Another change to members is waiting. Only the first one approved
              takes effect.
            </Text>
          )}
          {form.waitingPayment && (
            <Text style={styles.warning}>
              Payments waiting for approval stop working once members change.
            </Text>
          )}
          {current && (
            <>
              <Text style={styles.title}>People</Text>
              {current.members.map(({ account }) => {
                const removed = form.removed.includes(account);
                const update = form.updates.includes(account);
                const label = removed ? 'Keep' : 'Remove';
                return (
                  <GlassSurface
                    level={2}
                    noBlur
                    style={styles.card}
                    key={account}
                  >
                    <View style={styles.row}>
                      <MemberText style={[styles.name, styles.expand]}>
                        {name(account)}
                      </MemberText>
                      <SocialRowButton
                        label={label}
                        accessibilityLabel={
                          label + ' ' + spokenNames(name(account))
                        }
                        disabled={busy || (removed ? full : n <= 2)}
                        variant="secondary"
                        onPress={() => form.toggleRemoval(account)}
                      />
                    </View>
                    {!removed &&
                      form.alerts?.some(
                        (a) => a.account === account && a.kind === 'changed'
                      ) && (
                        <SocialRowButton
                          label={update ? 'Undo key update' : 'Update key'}
                          accessibilityLabel={
                            update
                              ? `Undo key update for ${spokenNames(name(account))}`
                              : `Update ${spokenNames(name(account))}'s key`
                          }
                          disabled={busy}
                          variant={update ? 'primary' : 'secondary'}
                          onPress={() => form.toggleUpdate(account)}
                        />
                      )}
                  </GlassSurface>
                );
              })}
              {additions.people.map((person) => (
                <GlassSurface
                  level={2}
                  noBlur
                  key={person.address}
                  style={styles.section}
                >
                  <MemberText style={styles.name}>{person.name}</MemberText>
                  {person.checking && (
                    <Text style={styles.muted}>Checking chat keys...</Text>
                  )}
                  <SocialRowButton
                    label="Remove"
                    accessibilityLabel={'Remove ' + spokenNames(person.name)}
                    disabled={busy}
                    variant="secondary"
                    onPress={() => additions.remove(person.address)}
                  />
                  {person.error?.reason === 'failed' && (
                    <SocialRowButton
                      label="Retry"
                      onPress={() => additions.retry(person.address)}
                    />
                  )}
                </GlassSurface>
              ))}
              <GlassButton
                label="Add people"
                variant="secondary"
                disabled={full || busy}
                onPress={() => setAdding((v) => !v)}
              />
              <Text style={styles.muted}>
                {n} / {MAX_GROUP_MEMBERS}
              </Text>
              {adding && !full && (
                <>
                  <RecipientSearchField search={search} />
                  {options.map((option, index) => (
                    <RecipientRow
                      first={index === 0}
                      last={index === options.length - 1}
                      key={option.address}
                      group
                      recipient={option}
                      disabled={busy || search.searchPending}
                      onPress={() => additions.add(option)}
                    />
                  ))}
                  {search.searchFailed && (
                    <GlassButton
                      label="Retry search"
                      onPress={() => void search.retrySearch()}
                    />
                  )}
                </>
              )}
              <Text style={styles.title}>Approvals needed</Text>
              <ApprovalStepper
                k={k}
                n={n}
                setEdited={form.setEdited}
                busy={busy}
              />
              <Text style={styles.center}>
                {k} of {n} people must approve
              </Text>
              {k === n && <Text style={styles.warning}>{everyoneWarning}</Text>}
              <ProposalFields
                until={form.until}
                setUntil={form.setUntil}
                description={form.description}
                setDescription={form.setDescription}
              />
              {form.fee != null && (
                <Text style={styles.name}>Group fee: {voi(form.fee)}</Text>
              )}
              {form.note != null && (
                <Text style={styles.name}>Note fee: {voi(form.note)}</Text>
              )}
            </>
          )}
          {form.problem && (
            <MemberText style={styles.warning}>{form.problem}</MemberText>
          )}
          {form.retry && (
            <GlassButton
              label="Retry"
              variant="secondary"
              onPress={form.retry}
            />
          )}
        </ScrollView>
        <View testID="change-footer" style={styles.footer}>
          <GlassButton
            label="Review"
            loading={busy}
            disabled={!form.valid}
            onPress={() => void form.review()}
          />
        </View>
        <TabBarKeyboardSpacer />
      </KeyboardAvoidingView>
    </>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    ...groupStyles(theme),
    footer: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
  });
