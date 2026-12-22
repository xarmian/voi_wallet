import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Keyboard } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import {
  getLedgerActivity,
  subscribeLedgerActivity,
} from '@/services/ledger/activity';
import { ledgerTransportService } from '@/services/ledger/transport';
import { LEDGER_CHAT_DOMAIN } from '@/services/messaging/ledgerChatKey';
import SigningPrompt from './SigningPrompt';
import LedgerConnectionModal from './ConnectionModal';
import { useLedgerPromptClaimed } from './ledgerPromptClaim';

interface Props {
  /**
   * Draw the prompts over the parent, which is a native Modal, instead of in
   * native Modals of their own. The parent's owner holds useLedgerPromptClaim.
   */
  inline?: boolean;
}

export default function LedgerPromptHost({ inline = false }: Props) {
  const activity = useSyncExternalStore(
    subscribeLedgerActivity,
    getLedgerActivity
  );
  const claimed = useLedgerPromptClaimed();
  if (!activity || (claimed && !inline)) return null;
  return <ActivePrompt activity={activity} inline={inline} />;
}

function ActivePrompt({
  activity,
  inline,
}: {
  activity: NonNullable<ReturnType<typeof getLedgerActivity>>;
  inline: boolean;
}) {
  const focused = useIsFocused();
  const [connecting, setConnecting] = useState(false);
  const [device, setDevice] = useState(() =>
    ledgerTransportService.getConnectedDevice()
  );
  useEffect(() => {
    const connected = ledgerTransportService.on('connected', (device) => {
      setDevice(device);
      setConnecting(false);
    });
    const disconnected = ledgerTransportService.on('disconnected', () =>
      setDevice(null)
    );
    return () => {
      connected();
      disconnected();
    };
  }, []);
  // A native Modal takes the focus from a text field under it; an inline prompt
  // has to close the keyboard itself.
  useEffect(() => {
    if (inline) Keyboard.dismiss();
  }, [inline, activity]);
  if (!focused) return null;
  const chat = activity.kind === 'chat-key';
  const repeat = chat && activity.step === 'repeat';
  return (
    <>
      <SigningPrompt
        inline={inline}
        visible={!connecting}
        onCancel={activity.cancel}
        device={device}
        isAwaitingConfirmation={!!device?.connected}
        showConnectDeviceButton={!device?.connected}
        onConnectDevice={() => setConnecting(true)}
        title={
          repeat
            ? 'Approve again on Ledger'
            : chat
              ? 'Confirm chat key on Ledger'
              : 'Confirm on Ledger'
        }
        message={
          repeat
            ? 'Approve the same request a second time. This checks that your Ledger gives the same chat key every time.'
            : chat
              ? `Your Ledger shows a request from ${LEDGER_CHAT_DOMAIN} for this account. Approve it only if the account on the device matches.`
              : 'Review the transaction on your Ledger and approve it to continue.'
        }
      />
      <LedgerConnectionModal
        inline={inline}
        visible={connecting}
        onClose={() => setConnecting(false)}
        initialDeviceId={activity.deviceId}
        title="Connect Ledger"
        description="Connect the Ledger that signs for this account."
      />
    </>
  );
}
