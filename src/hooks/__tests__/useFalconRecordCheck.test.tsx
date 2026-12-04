// The Receive gate for a post-quantum account belongs to one session. A lock
// (or a wipe) voids a pass: the gate reads 'checking' again and only a fresh
// check for the new session can show the address. A check that could not run
// because the app was locked runs again once the app is unlocked.
import { act, renderHook } from '@testing-library/react-native';
import { useFalconRecordCheck } from '../useFalconRecordCheck';
import {
  verifyFalconRecord,
  type FalconRecordCheck,
} from '@/services/wallet/falconRecordCheck';
import { enterLockedState } from '@/services/secure/sessionTeardown';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { AppLockSignal } from '@/services/secure/appLockState';

jest.mock('@/services/wallet/falconRecordCheck', () => ({
  verifyFalconRecord: jest.fn(),
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { clearPrivateKeyCache: jest.fn() },
}));

const check = jest.mocked(verifyFalconRecord);
const PQ = { id: 'pq', address: 'PQ_ADDRESS', type: 'falcon' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/** The unlock AuthContext performs: the vault first, then the lock signal. */
function unlock() {
  SessionKeyVault.set('123456', 'pin');
  AppLockSignal.setUnlocked(true);
}

beforeEach(() => {
  check.mockReset();
  unlock();
});

afterEach(() => {
  enterLockedState();
});

it('a lock voids a pass: the gate reads checking until a fresh check ends', async () => {
  check.mockResolvedValueOnce('ok');
  const { result } = await renderHook(() => useFalconRecordCheck(PQ));
  await act(async () => {});
  expect(result.current).toBe('ok');
  expect(check).toHaveBeenCalledTimes(1);

  const afterLock = deferred<FalconRecordCheck>();
  check.mockReturnValueOnce(afterLock.promise);
  await act(async () => enterLockedState());
  expect(result.current).toBe('checking');
  expect(check).toHaveBeenCalledTimes(2);

  // Locked, the fresh check can't read the key: still not 'ok'.
  await act(async () => afterLock.resolve('unreadable'));
  expect(result.current).toBe('unreadable');
});

it('an unreadable check runs again after unlock and can pass', async () => {
  await act(async () => enterLockedState());
  check.mockResolvedValueOnce('unreadable');
  const { result } = await renderHook(() => useFalconRecordCheck(PQ));
  await act(async () => {});
  expect(result.current).toBe('unreadable');

  check.mockResolvedValueOnce('ok');
  await act(async () => unlock());
  await act(async () => {});
  expect(check).toHaveBeenCalledTimes(2);
  expect(result.current).toBe('ok');
});

it('an unlock signal alone (no vault change) re-runs the check', async () => {
  await act(async () => enterLockedState());
  check.mockResolvedValueOnce('unreadable');
  const { result } = await renderHook(() => useFalconRecordCheck(PQ));
  await act(async () => {});
  expect(result.current).toBe('unreadable');

  check.mockResolvedValueOnce('ok');
  await act(async () => AppLockSignal.setUnlocked(true));
  await act(async () => {});
  expect(result.current).toBe('ok');
});

it('a result that lands after a lock is not shown', async () => {
  const beforeLock = deferred<FalconRecordCheck>();
  check.mockReturnValueOnce(beforeLock.promise);
  check.mockReturnValueOnce(new Promise(() => {}));
  const { result } = await renderHook(() => useFalconRecordCheck(PQ));
  await act(async () => enterLockedState());
  await act(async () => beforeLock.resolve('ok'));
  expect(result.current).toBe('checking');
});

it('a repeated unlock signal with no change does not re-run a pass', async () => {
  check.mockResolvedValue('ok');
  const { result } = await renderHook(() => useFalconRecordCheck(PQ));
  await act(async () => {});
  await act(async () => AppLockSignal.setUnlocked(true));
  expect(result.current).toBe('ok');
  expect(check).toHaveBeenCalledTimes(1);
});

it('checks the record against the address it will show', async () => {
  check.mockResolvedValue('ok');
  let shown = PQ;
  const { result, rerender } = await renderHook(() =>
    useFalconRecordCheck(shown)
  );
  await act(async () => {});
  expect(check).toHaveBeenLastCalledWith('pq', 'PQ_ADDRESS');
  expect(result.current).toBe('ok');

  // Same id, another address: checked again, for that address.
  check.mockResolvedValue('mismatch');
  shown = { ...PQ, address: 'OTHER_ADDRESS' };
  await rerender({});
  await act(async () => {});
  expect(check).toHaveBeenLastCalledWith('pq', 'OTHER_ADDRESS');
  expect(result.current).toBe('mismatch');
});

it('an ed25519 account is never checked', async () => {
  const { result } = await renderHook(() =>
    useFalconRecordCheck({ id: 's', address: 'S', type: 'standard' })
  );
  await act(async () => enterLockedState());
  expect(result.current).toBe('not-post-quantum');
  expect(check).not.toHaveBeenCalled();
});
