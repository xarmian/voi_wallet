// Crypto polyfills for the test environment, mirroring index.ts so algosdk and
// the crypto utils behave the same under jest. Buffer is required by algosdk;
// getRandomValues is provided by Node in the test runtime.
const { Buffer } = require('buffer');
global.Buffer = Buffer;

// Native process memory survives a JS reload. Tests may replace this value to
// simulate a cold start while retaining the same mocked native module.
global.__voiProcessSessionId = 'test-process-id';
jest.mock(
  './modules/voi-process-session',
  () => ({
    getNativeProcessSessionId: () => global.__voiProcessSessionId,
    forgetLink: () => {},
    takeStartLink: () => true,
  }),
  { virtual: true }
);

// The wipe's native cache clearing: each call reports the cache cleared.
// Suites that test a failure replace this mock themselves.
jest.mock(
  './modules/voi-wipe-caches',
  () => ({
    clearWebData: () => Promise.resolve(true),
    clearHttpCache: () => Promise.resolve(true),
  }),
  { virtual: true }
);

// react-native-image-colors loads its native module on import, which jest
// cannot provide, and the wipe imports it to clear its in-memory cache. This
// stand-in keeps that cache; colour extraction itself is unavailable.
jest.mock('react-native-image-colors', () => {
  let entries = {};
  const cache = {
    getItem: (key) => entries[key],
    setItem: (key, value) => {
      entries[key] = value;
    },
    removeItem: (key) => delete entries[key],
    clear: () => {
      entries = {};
      return true;
    },
  };
  const getColors = () =>
    Promise.reject(new Error('react-native-image-colors is mocked in jest'));
  return { __esModule: true, default: { getColors, cache }, getColors, cache };
});

// WalletConnect config (src/services/walletconnect/config.ts) throws at module
// load time if no project ID is configured. The real value comes from a .env
// file that jest does not load, so provide a harmless dummy here (setupFiles run
// before the module graph is imported) to let WalletConnect utils be unit-tested.
// Preserve a real, non-blank value if one is present; otherwise fall back to a
// dummy. (A whitespace-only value is treated as absent — config.ts trims and
// rejects blanks, so passing one through would still throw.)
const existingWcProjectId = process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID;
process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID =
  existingWcProjectId && existingWcProjectId.trim().length > 0
    ? existingWcProjectId
    : 'test-walletconnect-project-id';
