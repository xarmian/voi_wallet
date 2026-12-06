/**
 * Requests to a custom network's nodes never follow a redirect. They go
 * through expo/fetch with `redirect: 'manual'` (React Native's own fetch
 * can't refuse one), and any 3xx is an error that carries nothing of the
 * request: no URL, no token, no body. A node the person typed in can't send
 * the wallet, or its token, on to another address, http included.
 */
import { fetch as expoFetch } from 'expo/fetch';
import type { BaseHTTPClient, BaseHTTPClientResponse } from 'algosdk';

type Query = Record<string, unknown>;

/** A node answered with a redirect, which is never followed. */
export class RedirectRefusedError extends Error {
  readonly response: BaseHTTPClientResponse;
  constructor(status: number) {
    super(
      `The node redirected (status ${status}); redirects are not followed.`
    );
    this.name = 'RedirectRefusedError';
    this.response = { body: new Uint8Array(), status, headers: {} };
  }
}

export interface NoRedirectResponse {
  ok: boolean;
  status: number;
  statusText: string;
  url: string;
  headers: { forEach: (fn: (value: string, key: string) => void) => void };
  json(): Promise<unknown>;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** One request with redirects refused. Throws RedirectRefusedError on a 3xx. */
export async function fetchNoRedirect(
  url: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: Uint8Array;
    signal?: AbortSignal;
  } = {}
): Promise<NoRedirectResponse> {
  const response = (await expoFetch(url, {
    method: init.method ?? 'GET',
    headers: init.headers ?? {},
    ...(init.body ? { body: init.body as unknown as BodyInit } : {}),
    ...(init.signal ? { signal: init.signal } : {}),
    redirect: 'manual',
  })) as unknown as NoRedirectResponse;
  if (response.status >= 300 && response.status < 400)
    throw new RedirectRefusedError(response.status);
  return response;
}

class NodeHTTPError extends Error {
  readonly response: BaseHTTPClientResponse;
  constructor(response: BaseHTTPClientResponse, detail?: string) {
    super(
      `Network request error. Received status ${response.status}${detail ? `: ${detail}` : ''}`
    );
    this.name = 'NodeHTTPError';
    this.response = response;
  }
}

function headersOf(response: NoRedirectResponse): Record<string, string> {
  const out: Record<string, string> = {};
  response.headers?.forEach?.((value, key) => {
    out[key] = value;
  });
  return out;
}

/**
 * An algosdk BaseHTTPClient on fetchNoRedirect, for a custom network's algod
 * or indexer. The token goes in `tokenHeader` (never the URL), only when set.
 */
export class NoRedirectHTTPClient implements BaseHTTPClient {
  private readonly base: string;
  constructor(
    private readonly tokenHeader: string,
    private readonly token: string,
    baseUrl: string
  ) {
    this.base = baseUrl.replace(/\/+$/, '');
  }

  private url(relativePath: string, query?: Query): string {
    const path = relativePath.startsWith('/')
      ? relativePath
      : `/${relativePath}`;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {}))
      if (value !== undefined && value !== null) params.set(key, String(value));
    const search = params.toString();
    return `${this.base}${path}${search ? `?${search}` : ''}`;
  }

  private async send(
    method: string,
    relativePath: string,
    body: Uint8Array | undefined,
    query: Query | undefined,
    requestHeaders: Record<string, string> | undefined
  ): Promise<BaseHTTPClientResponse> {
    const headers: Record<string, string> = { ...(requestHeaders ?? {}) };
    if (this.token) headers[this.tokenHeader] = this.token;
    const response = await fetchNoRedirect(this.url(relativePath, query), {
      method,
      headers,
      body,
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    const result = {
      body: bytes,
      status: response.status,
      headers: headersOf(response),
    };
    if (!response.ok) {
      let detail: string | undefined;
      try {
        const parsed = JSON.parse(new TextDecoder().decode(bytes));
        if (typeof parsed?.message === 'string') detail = parsed.message;
      } catch {
        // Not JSON: the status alone describes it.
      }
      throw new NodeHTTPError(result, detail);
    }
    return result;
  }

  get(
    relativePath: string,
    query?: Query,
    requestHeaders?: Record<string, string>
  ): Promise<BaseHTTPClientResponse> {
    return this.send('GET', relativePath, undefined, query, requestHeaders);
  }

  post(
    relativePath: string,
    data: Uint8Array,
    query?: Query,
    requestHeaders?: Record<string, string>
  ): Promise<BaseHTTPClientResponse> {
    return this.send('POST', relativePath, data, query, requestHeaders);
  }

  delete(
    relativePath: string,
    data?: Uint8Array,
    query?: Query,
    requestHeaders?: Record<string, string>
  ): Promise<BaseHTTPClientResponse> {
    return this.send('DELETE', relativePath, data, query, requestHeaders);
  }
}
