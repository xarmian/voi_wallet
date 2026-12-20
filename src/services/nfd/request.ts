import { fetch as expoFetch } from 'expo/fetch';
import { withTimeout } from '@/utils/withTimeout';

export class NfdRequestError extends Error {
  constructor(
    public kind: 'timeout' | 'network',
    message: string
  ) {
    super(message);
    this.name = 'NfdRequestError';
  }
}

export async function nfdGetJson(
  url: string,
  options: { timeoutMs: number; fetchImpl?: typeof fetch }
): Promise<{ status: number; ok: boolean; body: unknown }> {
  const fetchImpl = options.fetchImpl ?? (expoFetch as unknown as typeof fetch);
  // One deadline for the headers and the body: a stalled body times out too,
  // and the request is aborted then rather than left open.
  const controller = new AbortController();
  const request = async () => {
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        credentials: 'omit',
        // A redirect would take the request off the pinned host. React
        // Native's own fetch can't refuse one; expo/fetch hands a 3xx back
        // with 'manual', and it is refused below (not ok).
        redirect: 'manual',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      return {
        status: response.status,
        ok: response.ok,
        body: response.ok ? await response.json() : null,
      };
    } catch {
      throw new NfdRequestError('network', "Couldn't read from NFDomains.");
    }
  };
  return withTimeout(request(), options.timeoutMs, () => {
    controller.abort();
    return new NfdRequestError('timeout', 'NFDomains took too long to answer.');
  });
}
