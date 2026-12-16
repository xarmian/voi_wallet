import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { useIsFocused } from '@react-navigation/native';
import {
  getLedgerActivity,
  subscribeLedgerActivity,
} from '@/services/ledger/activity';
import { ledgerTransportService } from '@/services/ledger/transport';
import { LEDGER_CHAT_DOMAIN } from '@/services/messaging/ledgerChatKey';
import SigningPrompt from './SigningPrompt';
import LedgerConnectionModal from './ConnectionModal';

export default function LedgerPromptHost() {
  const activity = useSyncExternalStore(
    subscribeLedgerActivity,
    getLedgerActivity
  );
  return activity ? <ActivePrompt activity={activity} /> : null;
}

function ActivePrompt({
  activity,
}: {
  activity: NonNullable<ReturnType<typeof getLedgerActivity>>;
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
  if (!focused) return null;
  const chat = activity.kind === 'chat-key';
  const repeat = chat && activity.step === 'repeat';
  return (
    <>
      <SigningPrompt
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
        visible={connecting}
        onClose={() => setConnecting(false)}
        initialDeviceId={activity.deviceId}
        title="Connect Ledger"
        description="Connect the Ledger that signs for this account."
      />
    </>
  );
}
