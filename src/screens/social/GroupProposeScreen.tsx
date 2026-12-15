import type algosdk from 'algosdk';
import React, { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import UniversalHeader from '@/components/common/UniversalHeader';
import NetworkBadge from '@/components/network/NetworkBadge';
import { GlassButton } from '@/components/common/GlassButton';
import { groupStyles } from '@/components/social/GroupDetails';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import {
  blockTime,
  proposalWindow,
} from '@/services/messaging/groups/blockTime';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import { TransactionService } from '@/services/transactions';
import {
  Arc200TransactionService,
  rewindowArc200Transfer,
} from '@/services/transactions/arc200';
import { useGroupThread } from '@/store/groupsStore';
import type { AssetBalance, AssetParams } from '@/types/wallet';
import {
  formatBaseUnitsToAmount,
  parseAmountToBaseUnits,
  sanitizeAmountInput,
} from '@/utils/bigint';
import {
  GroupRoute,
  useGroupRead,
  type GroupNavigation,
  type GroupProps,
} from './GroupRoute';
import { RecipientRow, RecipientSearchField } from './RecipientRow';
import { useRecipientSearch, type RecipientOption } from './useRecipientSearch';
import {
  approvalCopy,
  assetName,
  byteCount,
  decodePayment,
  groupNetwork,
  holdDraft,
  useApprovalReason,
  useGroupBalance,
  usePaymentSignal,
  voi,
} from './useGroupProposals';

export default function GroupProposeScreen() {
  return <GroupRoute title="Propose" screen={Propose} />;
}
const assetKey = (a: AssetBalance) =>
  a.assetType === 'arc200'
    ? 'arc-' + (a.contractId ?? a.assetId)
    : 'asa-' + a.assetId;
function Propose({ group, address, ready }: GroupProps) {
  const row = useGroupThread(group);
  const { finished, retry } = useGroupRead(group, ready);
  const { balance, failed, retry: retryBalance } = useGroupBalance(row, ready);
  const reason = useApprovalReason(row, address, ready);
  const signal = usePaymentSignal();
  const styles = useThemedStyles(groupStyles);
  const navigation = useNavigation<GroupNavigation>();
  const search = useRecipientSearch();
  const [choice, setChoice] = useState('voi');
  const [recipient, setRecipient] = useState<RecipientOption>();
  const [assetId, setAssetId] = useState('');
  const [optInAsset, setOptInAsset] = useState<AssetParams | null>();
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [until, setUntil] = useState<number>();
  const [error, setError] = useState('');
  const [fee, setFee] = useState<bigint>();
  const [busy, setBusy] = useState(false);
  const building = useRef(false);
  const release = useRef<(() => void) | undefined>(undefined);
  const optIn = choice === 'optIn';
  const native = choice === 'voi';
  const asset = balance?.assets.find((a) => assetKey(a) === choice);
  const id = Number(assetId);
  const validId = Number.isSafeInteger(id) && id > 0;
  const alreadyAdded = balance?.assets.some(
    (a) => a.assetType !== 'arc200' && a.assetId === id
  );
  const [attempt, setAttempt] = useState(0);
  useEffect(() => () => release.current?.(), []);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    void groupNetwork()
      .getSuggestedParams()
      .then(
        (p) => {
          if (active) setFee(BigInt(p.minFee));
        },
        () => {
          if (active) setError("Couldn't read the fee. Try again.");
        }
      );
    return () => {
      active = false;
    };
  }, [ready, attempt]);
  useEffect(() => {
    if (!optIn || !validId || alreadyAdded || !ready) return;
    let active = true;
    const timer = setTimeout(
      () =>
        void groupNetwork()
          .getCachedAssetParams(id)
          .then(
            (value) => {
              if (active) setOptInAsset(value);
            },
            () => {
              if (active) setOptInAsset(null);
            }
          ),
      300
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [optIn, id, validId, alreadyAdded, ready]);
  const reserve = balance
    ? BigInt(balance.amount) - BigInt(balance.minBalance)
    : 0n;
  const spendable = reserve - (fee ?? 0n);
  let units = 0n;
  let validation = '';
  if (!optIn && amount && fee !== undefined) {
    try {
      units = parseAmountToBaseUnits(amount, asset?.decimals ?? 6);
      if (units <= 0n) validation = 'Enter an amount greater than 0';
      else if (native && units > spendable)
        validation =
          'Amount exceeds spendable balance (after fees & minimum balance)';
      else if (asset && units > BigInt(asset.amount))
        validation = 'Amount exceeds your balance';
    } catch {
      validation = 'Enter a valid amount';
    }
  }
  if (optIn && assetId && (!validId || optInAsset === null))
    validation = 'Enter a valid asset ID.';
  if (optIn && alreadyAdded) validation = 'The group already has this asset.';
  if (balance && fee !== undefined && spendable < (optIn ? 100000n : 0n))
    validation = "The group doesn't have enough spendable VOI.";
  const valid =
    !!balance &&
    fee !== undefined &&
    !failed &&
    !validation &&
    !reason &&
    (optIn
      ? !!optInAsset && validId
      : !!recipient && units > 0n && (native || !!asset));
  async function review() {
    const active = signal.current;
    if (!active || active.aborted || !valid || building.current) return;
    building.current = true;
    setBusy(true);
    setError('');
    try {
      const network = groupNetwork();
      const [params, round, seconds] = await Promise.all([
        network.getSuggestedParams(),
        network.getLastRound(),
        blockTime(),
      ]);
      if (active.aborted) return;
      const { window, firstValid, lastValid } = proposalWindow(
        round,
        seconds,
        Date.now(),
        until
      );
      const current = { ...params, fee: params.minFee, flatFee: true };
      const suggested = { ...current, firstValid, lastValid };
      setFee(BigInt(params.minFee));
      const input = {
        from: group,
        to: optIn ? group : recipient!.address,
        amount: units,
        networkId: messagingNetworkId(),
      };
      let txns: algosdk.Transaction[];
      if (native) {
        txns = [
          (await TransactionService.buildVoiTransaction(input, suggested)).txn,
        ];
      } else if (asset?.assetType === 'arc200') {
        const transfer =
          await Arc200TransactionService.buildArc200TransferGroup(
            {
              ...input,
              contractId: asset.contractId ?? asset.assetId,
              groupSender: true,
            },
            window === 2 ? current : suggested
          );
        txns =
          window === 2
            ? rewindowArc200Transfer(transfer, firstValid, lastValid)
            : transfer.transactions;
      } else {
        const { txn } = await TransactionService.buildAsaTransaction(
          { ...input, assetId: optIn ? id : asset!.assetId },
          suggested
        );
        txns = [txn];
      }
      if (active.aborted) return;
      const view = decodePayment(group, txns, BigInt(params.minFee));
      if (view.kind === 'unsupported') {
        setError(approvalCopy.unknown);
        return;
      }
      const debit =
        view.kind === 'pay'
          ? view.amount
          : optIn
            ? 100000n
            : view.txns.length === 2
              ? 28500n
              : 0n;
      if (view.fees + debit > reserve) {
        setError(
          "The group doesn't have enough spendable VOI for this payment and its fees."
        );
        return;
      }
      release.current?.();
      release.current = holdDraft({
        group,
        account: address,
        txns: view.txns,
        description,
        window,
      });
      navigation.navigate('GroupProposalReview', {
        groupAddress: group,
        mode: 'propose',
        proposalId: view.id,
      });
    } catch (e) {
      if (!active.aborted)
        setError(
          e instanceof Error && e.message.startsWith('Choose a time')
            ? e.message
            : "Couldn't build this payment. Check your connection and try again."
        );
    } finally {
      setBusy(false);
      building.current = false;
    }
  }
  function option(key: string, label: string) {
    return (
      <TouchableOpacity
        key={key}
        accessibilityRole="radio"
        accessibilityState={{ checked: key === choice }}
        style={styles.row}
        onPress={() => {
          setChoice(key);
          setAmount('');
          setError('');
        }}
      >
        <Text style={styles.name}>{key === choice ? '◉' : '○'}</Text>
        <Text style={[styles.name, styles.expand]}>{label}</Text>
      </TouchableOpacity>
    );
  }
  return (
    <>
      <UniversalHeader
        title="Propose"
        showBackButton
        showAccountSelector={false}
        onBackPress={() => navigation.goBack()}
        rightAction={<NetworkBadge compact />}
      />
      <KeyboardAvoidingView
        style={styles.expand}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.content}
        >
          {row?.proposals.some((p) => p.status === 'waiting') && (
            <Text style={styles.warning}>
              Another proposal is waiting. If both are approved, both are sent.
            </Text>
          )}
          {reason && <Text style={styles.warning}>{approvalCopy[reason]}</Text>}
          {balance && (
            <>
              <Text style={styles.title}>Asset</Text>
              <View>
                {option('voi', voi(balance.amount))}
                {balance.assets.map((a) =>
                  option(
                    assetKey(a),
                    `${formatBaseUnitsToAmount(a.amount, a.decimals)} ${assetName(a)} · ${a.assetType === 'arc200' ? 'ARC-200' : 'ASA'} #${a.contractId ?? a.assetId}`
                  )
                )}
                {option('optIn', 'Add an asset to the group')}
              </View>
              {optIn ? (
                <>
                  <Text style={styles.name}>Asset ID</Text>
                  <TextInput
                    style={styles.input}
                    accessibilityLabel="Asset ID"
                    keyboardType="number-pad"
                    value={assetId}
                    onChangeText={(s) => {
                      if (/^\d*$/.test(s)) {
                        setOptInAsset(undefined);
                        setAssetId(s);
                      }
                    }}
                  />
                  {optInAsset && (
                    <Text style={styles.name}>
                      {assetName(optInAsset)} (ASA #{id})
                    </Text>
                  )}
                  <Text style={styles.muted}>
                    Adding an asset locks 0.1 VOI in the group.
                  </Text>
                </>
              ) : (
                <>
                  <Text style={styles.name}>Recipient</Text>
                  {recipient ? (
                    <>
                      <RecipientRow
                        group
                        recipient={recipient}
                        disabled
                        status="Ready"
                        onPress={() => {}}
                      />
                      <GlassButton
                        label="Change recipient"
                        variant="ghost"
                        onPress={() => setRecipient(undefined)}
                      />
                    </>
                  ) : (
                    <>
                      <RecipientSearchField search={search} />
                      <ScrollView
                        style={styles.recipients}
                        nestedScrollEnabled
                        keyboardShouldPersistTaps="handled"
                      >
                        {search.searchResults.map((person) => (
                          <RecipientRow
                            group
                            key={person.address}
                            recipient={person}
                            disabled={
                              search.searchPending || person.address === group
                            }
                            onPress={() => setRecipient(person)}
                          />
                        ))}
                      </ScrollView>
                      {search.searchFailed && (
                        <GlassButton
                          label="Retry search"
                          onPress={() => void search.retrySearch()}
                        />
                      )}
                    </>
                  )}
                  <Text style={styles.name}>Amount</Text>
                  <TextInput
                    style={styles.input}
                    accessibilityLabel="Amount"
                    keyboardType="decimal-pad"
                    value={amount}
                    onChangeText={(t) =>
                      setAmount((prev) => sanitizeAmountInput(t) ?? prev)
                    }
                  />
                  {native && fee !== undefined && (
                    <Text style={styles.muted}>
                      Spendable: {voi(spendable > 0n ? spendable : 0n)}
                    </Text>
                  )}
                </>
              )}
              {!!validation && <Text style={styles.warning}>{validation}</Text>}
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
                    setUntil(
                      until ?? Math.ceil((Date.now() + 7200000) / 60000) * 60000
                    )
                  }
                />
              </View>
              {until !== undefined && (
                <TimePicker time={until} change={setUntil} />
              )}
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
              <Text style={styles.muted}>
                {byteCount(description)}/140 bytes
              </Text>
            </>
          )}
          {!!error && <Text style={styles.warning}>{error}</Text>}
          {failed ||
          (finished && !row?.members) ||
          (!!error && fee === undefined) ? (
            <GlassButton
              label="Retry"
              onPress={() => {
                setError('');
                setAttempt((n) => n + 1);
                retry();
                retryBalance();
              }}
            />
          ) : !balance ? (
            <Text style={styles.muted}>Loading...</Text>
          ) : null}
          <GlassButton
            label="Review"
            disabled={!valid || busy}
            loading={busy}
            onPress={() => void review()}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </>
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
