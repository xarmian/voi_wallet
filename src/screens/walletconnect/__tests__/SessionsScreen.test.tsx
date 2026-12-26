import React from 'react';
import { Alert } from 'react-native';
import { EventEmitter } from 'events';
import { act, fireEvent, render } from '@testing-library/react-native';
import type { WalletConnectSession } from '@/services/walletconnect';
import SessionsScreen from '../SessionsScreen';

const mockGetActiveSessions = jest.fn();
const mockDisconnectSession = jest.fn();
const mockServiceEvents = new EventEmitter();

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/services/walletconnect', () => ({
  WalletConnectService: {
    getInstance: () =>
      Object.assign(mockServiceEvents, {
        getActiveSessions: mockGetActiveSessions,
        disconnectSession: mockDisconnectSession,
      }),
  },
}));
jest.mock('@/components/common/UniversalHeader', () => {
  const { Text } = require('react-native');
  return function Header({ title }: { title: string }) {
    return <Text>{title}</Text>;
  };
});
// The real hook over the mocked light theme, so the styles render.
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: jest.requireActual('@/hooks/useThemedStyles')
    .useThemedStyles,
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('expo-image', () => ({ Image: 'Image' }));

let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 390,
    height: 844,
    scale: 3,
    fontScale: mockFontScale,
  }),
}));

type ScreenProps = React.ComponentProps<typeof SessionsScreen>;

const INVISIBLE = /[\u200b\u2028\u2029\ufeff\u202e]/;

function sessionWith(
  topic: string,
  peerMetadata: unknown,
  peerOverride?: unknown
): WalletConnectSession {
  return {
    topic,
    peerMetadata,
    namespaces: {
      algorand: { accounts: [], methods: [], events: [], chains: [] },
    },
    expiry: Math.floor(Date.now() / 1000) + 3600,
    acknowledged: true,
    controller: 'controller',
    self: {
      publicKey: 'self',
      metadata: { name: 'Voi Wallet', description: '', url: '', icons: [] },
    },
    peer:
      peerOverride === undefined
        ? { publicKey: 'peer', metadata: peerMetadata }
        : peerOverride,
  } as unknown as WalletConnectSession;
}

async function renderScreen(sessions: WalletConnectSession[]) {
  mockGetActiveSessions.mockReturnValue(sessions);
  const navigation = { navigate: jest.fn(), goBack: jest.fn() };
  const screen = await render(
    <SessionsScreen
      navigation={navigation as unknown as ScreenProps['navigation']}
    />
  );
  await screen.findByText(`Active Connections (${sessions.length})`);
  return screen;
}

function alertMessage(): string {
  const calls = jest.mocked(Alert.alert).mock.calls;
  expect(calls).toHaveLength(1);
  return String(calls[0][1]);
}

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  mockFontScale = 1;
});

describe("the sessions list shows each dApp's name, URL and description as safe text", () => {
  const tricky = sessionWith('tricky', {
    name: 'Test\u200b\u200bDapp\u2028Line2\ufeff',
    url: 'https://exa\u200bmple.com\u202e',
    description: 'Desc\u2029with\u200bhidden\u202etext',
    icons: [],
  });

  it('drops invisible characters and line breaks from the name, URL and description', async () => {
    const screen = await renderScreen([tricky]);
    expect(screen.getByText('TestDapp Line2')).toBeTruthy();
    expect(screen.getByText('https://example.com')).toBeTruthy();
    expect(screen.getByText('Desc withhidden text')).toBeTruthy();
    expect(screen.queryAllByText(INVISIBLE)).toHaveLength(0);
  });

  it('labels the disconnect button with the safe name', async () => {
    const screen = await renderScreen([tricky]);
    expect(screen.getByLabelText('Disconnect TestDapp Line2')).toBeTruthy();
    expect(screen.queryAllByLabelText(INVISIBLE)).toHaveLength(0);
  });

  it('names the dApp with the safe name in the disconnect confirmation', async () => {
    const screen = await renderScreen([tricky]);
    await fireEvent.press(screen.getByLabelText('Disconnect TestDapp Line2'));
    const message = alertMessage();
    expect(message).toContain('TestDapp Line2');
    expect(message).not.toMatch(INVISIBLE);
  });

  it('falls back to Unknown dApp for a name made only of invisible characters', async () => {
    const screen = await renderScreen([
      sessionWith('blank', {
        name: '\u200b\ufeff',
        url: 'https://blank.example',
        description: '',
        icons: [],
      }),
    ]);
    expect(screen.getByText('Unknown dApp')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Disconnect Unknown dApp'));
    expect(alertMessage()).toContain('Unknown dApp');
  });

  it('names the same dApp in the card and the confirmation when only the peer carries the metadata', async () => {
    const screen = await renderScreen([
      sessionWith('peer-only', undefined, {
        publicKey: 'peer',
        metadata: {
          name: 'Peer Only Dapp',
          url: 'https://peer.example',
          description: '',
          icons: [],
        },
      }),
    ]);
    expect(screen.getByText('Peer Only Dapp')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Disconnect Peer Only Dapp'));
    const message = alertMessage();
    expect(message).toContain('Peer Only Dapp');
    expect(message).not.toContain('Unknown dApp');
  });

  it('shows the fallback name, no URL and no description for non-string values', async () => {
    const screen = await renderScreen([
      sessionWith('odd', {
        name: { text: 'not a string' },
        url: 99,
        description: { text: 'not a string' },
        icons: [],
      }),
    ]);
    expect(screen.getByText('Unknown dApp')).toBeTruthy();
    expect(screen.getByLabelText('Disconnect Unknown dApp')).toBeTruthy();
    expect(screen.queryByText('99')).toBeNull();
    expect(screen.queryByText(/not a string/)).toBeNull();
  });

  it('cuts a long name to 60 characters but shows a long URL in full', async () => {
    const longUrl = `https://${'a'.repeat(100)}.example`;
    const screen = await renderScreen([
      sessionWith('long', {
        name: 'N'.repeat(80),
        url: longUrl,
        description: '',
        icons: [],
      }),
    ]);
    expect(screen.getByText('N'.repeat(60))).toBeTruthy();
    expect(screen.queryByText('N'.repeat(80))).toBeNull();
    expect(screen.getByText(longUrl)).toBeTruthy();
  });
});

describe('the time on a card', () => {
  const metadata = { name: 'Dapp', url: '', description: '', icons: [] };
  const at = Date.UTC(2026, 11, 24, 15, 30);

  it('is when a v1 session was connected, on each card', async () => {
    const screen = await renderScreen([
      { ...sessionWith('one', metadata), connectedAt: at },
      { ...sessionWith('two', metadata), connectedAt: at + 86_400_000 },
    ]);
    for (const time of [at, at + 86_400_000]) {
      const text = `Connected: ${new Date(time).toLocaleString()}`;
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(screen.queryByText(/Expires/)).toBeNull();
  });

  it('is left out for a v1 session stored without one', async () => {
    const screen = await renderScreen([
      { ...sessionWith('one', metadata), connectedAt: null },
    ]);
    expect(screen.queryByText(/Connected:|Expires/)).toBeNull();
  });

  it('is the expiry for a v2 session', async () => {
    const screen = await renderScreen([sessionWith('one', metadata)]);
    expect(screen.getByText(/^Expires: \d+m$|^Expires: 1h$/)).toBeTruthy();
    expect(screen.queryByText(/Connected:/)).toBeNull();
  });
});

describe('while the screen is open', () => {
  const dapp = (name: string) =>
    sessionWith(name, { name, url: '', description: '', icons: [] });

  it('a session that ends leaves the list', async () => {
    const screen = await renderScreen([dapp('Ending'), dapp('Staying')]);
    mockGetActiveSessions.mockReturnValue([dapp('Staying')]);
    await act(async () => {
      mockServiceEvents.emit('sessions_changed');
    });
    expect(screen.queryByText('Ending')).toBeNull();
    expect(screen.getByText('Staying')).toBeTruthy();
  });

  it('it listens once, and no longer after it closes', async () => {
    const screen = await renderScreen([dapp('Staying')]);
    expect(mockServiceEvents.listenerCount('sessions_changed')).toBe(1);
    await screen.unmount();
    expect(mockServiceEvents.listenerCount('sessions_changed')).toBe(0);
  });
});

describe('the button to scan a QR code', () => {
  const button = { name: 'Scan QR Code' };

  it('opens the scanner when nothing is connected', async () => {
    mockGetActiveSessions.mockReturnValue([]);
    const navigate = jest.fn();
    const screen = await render(
      <SessionsScreen
        navigation={{ navigate } as unknown as ScreenProps['navigation']}
      />
    );
    await fireEvent.press(await screen.findByRole('button', button));
    expect(navigate.mock.calls).toEqual([['QRScanner']]);
  });

  it('is not there next to a connection', async () => {
    const screen = await renderScreen([
      sessionWith('one', { name: 'Dapp', url: '', description: '', icons: [] }),
    ]);
    expect(screen.queryByRole('button', button)).toBeNull();
  });
});

// 'Connections' is 11 characters of at most 0.62 x 20 each, on a line of the
// window's 390 less the 16 either side: it fits up to 2.62 times its size.
it.each([
  [1, undefined],
  [3.1, 358 / (11 * 20 * 0.62)],
])(
  'at font scale %s the section title is enlarged at most %s times',
  async (fontScale, multiplier) => {
    mockFontScale = fontScale;
    const screen = await renderScreen([
      sessionWith('one', { name: 'Dapp', url: '', description: '', icons: [] }),
    ]);
    const { maxFontSizeMultiplier } = screen.getByText(
      'Active Connections (1)'
    ).props;
    if (multiplier === undefined) {
      expect(maxFontSizeMultiplier).toBeUndefined();
    } else {
      expect(maxFontSizeMultiplier).toBeCloseTo(multiplier, 5);
    }
  }
);
