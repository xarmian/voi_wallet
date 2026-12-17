import { GlassSurface } from '@/components/common/GlassSurface';
import React from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
} from 'react-native';
import { GlassButton } from '@/components/common/GlassButton';
import { Ionicons } from '@/components/common/Ionicons';
import { groupStyles } from '@/components/social/GroupDetails';
import { useTheme } from '@/contexts/ThemeContext';
import type { Theme } from '@/constants/themes';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { byteCount } from './useGroupProposals';

export function ApprovalStepper({
  k,
  n,
  setEdited,
  busy = false,
}: {
  k: number;
  n: number;
  setEdited: (k: number) => void;
  busy?: boolean;
}) {
  const styles = useThemedStyles(createStyles);
  return (
    <GlassSurface level={1} style={styles.stepper}>
      <StepButton
        increase={false}
        disabled={busy || k === 1}
        press={() => setEdited(k - 1)}
      />
      <Text style={styles.title}>{k}</Text>
      <StepButton
        increase
        disabled={busy || k >= n}
        press={() => setEdited(k + 1)}
      />
    </GlassSurface>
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

export function ProposalFields({
  until,
  setUntil,
  description,
  setDescription,
}: {
  until?: number;
  setUntil: (time?: number) => void;
  description: string;
  setDescription: (text: string) => void;
}) {
  const styles = useThemedStyles(groupStyles);
  return (
    <GlassSurface level={2} style={styles.section}>
      <Text style={styles.name}>Window</Text>
      <View style={styles.actions}>
        <GlassButton
          label="Live (about 46 min)"
          variant={until === undefined ? 'primary' : 'secondary'}
          onPress={() => setUntil(undefined)}
        />
        <GlassButton
          label="Open until..."
          variant={until === undefined ? 'secondary' : 'primary'}
          onPress={() =>
            setUntil(until ?? Math.ceil((Date.now() + 7200000) / 60000) * 60000)
          }
        />
      </View>
      {until !== undefined && <TimePicker time={until} change={setUntil} />}
      <Text style={styles.name}>Note to members (encrypted)</Text>
      <TextInput
        style={styles.input}
        accessibilityLabel="Note to members"
        multiline
        value={description}
        onChangeText={(t) => {
          if (byteCount(t) <= 140) setDescription(t);
        }}
      />
      <Text style={styles.muted}>{byteCount(description)}/140 bytes</Text>
    </GlassSurface>
  );
}
function TimePicker({
  time,
  change,
}: {
  time: number;
  change: (value: number) => void;
}) {
  const styles = useThemedStyles(groupStyles);
  const date = new Date(time);
  return (
    <View>
      <Text style={styles.muted}>
        Choose a date and time from 1 hour to 7 days from now.
      </Text>
      {(
        [
          [
            'day',
            1440,
            date.toLocaleDateString('en-US', {
              month: 'short',
              day: 'numeric',
              weekday: 'short',
            }),
          ],
          ['hour', 60, date.toLocaleTimeString('en-US', { hour: 'numeric' })],
          ['minute', 1, String(date.getMinutes()).padStart(2, '0') + ' min'],
        ] as const
      ).map(([unit, step, label]) => (
        <View key={unit} style={styles.row}>
          <GlassButton
            variant="secondary"
            label="−"
            accessibilityLabel={'Previous ' + unit}
            onPress={() => change(time - step * 60000)}
          />
          <Text style={[styles.center, styles.expand]}>{label}</Text>
          <GlassButton
            variant="secondary"
            label="+"
            accessibilityLabel={'Next ' + unit}
            onPress={() => change(time + step * 60000)}
          />
        </View>
      ))}
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    ...groupStyles(theme),
    stepper: {
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.sm,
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
  });
