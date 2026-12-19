import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";

export type FetchLike = typeof fetch;
export type HostResolver = (hostname: string) => Promise<string[]>;
export const defaultResolveHost: HostResolver = async (hostname) =>
  (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);

export async function resolveSafeProviderDestination(
  url: URL,
  resolver: (hostname: string) => Promise<string[]>,
  allowLocal: boolean,
): Promise<string[]> {
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isLoopbackHost(host)) {
    if (!allowLocal) throw new Error("PROVIDER_DESTINATION_NOT_ALLOWED");
    return [host === "localhost" || host.endsWith(".localhost") ? "127.0.0.1" : host];
  }
  const addresses = isIP(host) ? [host] : await resolver(host);
  if (!addresses.length || addresses.some((address) => !isPublicAddress(address))) {
    throw new Error("PROVIDER_DESTINATION_NOT_ALLOWED");
  }
  return addresses;
}

export async function requestPinnedDestination(
  url: URL,
  address: string,
  method: "GET" | "POST",
  headers: Record<string, string>,
  body: string | undefined,
  signal: AbortSignal,
): Promise<{ status: number; body: string; headers: Record<string, string> }> {
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  const pinnedLookup: LookupFunction = (_hostname, options, callback) => {
    const family = isIP(address);
    if (options.all) callback(null, [{ address, family }]);
    else callback(null, address, family);
  };
  return await new Promise((resolve, reject) => {
    const requestOptions = { method, headers, lookup: pinnedLookup, agent: false, signal, timeout: 15_000 };
    const outgoing = request(url, requestOptions, (incoming) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      incoming.on("data", (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buffer.length;
        if (bytes > 5 * 1024 * 1024) {
          incoming.destroy(new Error("PROVIDER_RESPONSE_TOO_LARGE"));
          return;
        }
        chunks.push(buffer);
      });
      incoming.once("error", reject);
      incoming.once("end", () => {
        const responseHeaders = Object.fromEntries(
          Object.entries(incoming.headers).flatMap(([name, value]) => {
            if (typeof value === "string") return [[name, value]];
            if (Array.isArray(value)) return [[name, value.join(",")]];
            return [];
          }),
        );
        resolve({ status: incoming.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: responseHeaders });
      });
    });
    outgoing.once("error", reject);
    outgoing.once("timeout", () => outgoing.destroy(new Error("PROVIDER_TIMEOUT")));
    if (body !== undefined) outgoing.write(body);
    outgoing.end();
  });
}

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1") return true;
  return isIP(host) === 4 && host.startsWith("127.");
}

function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const octets = address.split(".").map(Number);
    const [a = 0, b = 0, c = 0] = octets;
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 192 && b === 88 && c === 99) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113));
  }
  if (version === 6) {
    const normalized = address.toLowerCase();
    return (normalized.startsWith("2") || normalized.startsWith("3")) &&
      !normalized.startsWith("2001:db8:") &&
      !normalized.startsWith("2001:10:");
  }
  return false;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function object(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

export function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}


// ---------------------------------------------------------------------------------------------
// Shared HTTP client for native adapters. Same destination rules as the OpenAI-compatible adapter:
// DNS is resolved once, every address must be public (or an allowed local one), the connection is
// pinned to the vetted address, redirects are refused and bodies are size-limited.
// ---------------------------------------------------------------------------------------------

export interface HttpResult { status: number; body: string; headers: Record<string, string> }
export type SseEvent = { event?: string; data: string };

export function statusToErrorCode(status: number): string {
  if (status === 401 || status === 403) return "PROVIDER_AUTHENTICATION_FAILED";
  if (status === 429) return "PROVIDER_RATE_LIMITED";
  if (status >= 500) return "PROVIDER_UPSTREAM_UNAVAILABLE";
  return "PROVIDER_REQUEST_REJECTED";
}

export class SafeHttpClient {
  constructor(
    private readonly options: {
      allowLocal?: boolean;
      fetcher?: FetchLike | undefined;
      resolveHost?: HostResolver | undefined;
      timeoutMs?: number;
    } = {},
  ) {}

  private async destination(url: URL): Promise<string> {
    try {
      const addresses = await resolveSafeProviderDestination(url, this.options.resolveHost ?? defaultResolveHost, this.options.allowLocal === true);
      return addresses[0]!;
    } catch (error) {
      if (error instanceof Error && error.message === "PROVIDER_DESTINATION_NOT_ALLOWED") throw error;
      throw new Error("PROVIDER_DNS_RESOLUTION_FAILED");
    }
  }

  private signalFor(signal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 30_000);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  /** One JSON round trip. Throws provider error codes; never includes the response body or credential. */
  async json(method: "GET" | "POST", url: URL, headers: Record<string, string>, body?: unknown, signal?: AbortSignal): Promise<{ payload: Record<string, unknown>; headers: Record<string, string> }> {
    const destination = await this.destination(url);
    const timeoutSignal = this.signalFor(signal);
    const payloadText = method === "POST" ? JSON.stringify(body ?? {}) : undefined;
    const allHeaders = { ...(method === "POST" ? { "content-type": "application/json" } : {}), ...headers };
    let result: HttpResult;
    try {
      if (this.options.fetcher) {
        const response = await this.options.fetcher(url, { method, redirect: "error", headers: allHeaders, signal: timeoutSignal, ...(payloadText !== undefined ? { body: payloadText } : {}) });
        result = { status: response.status, body: await response.text(), headers: Object.fromEntries(response.headers.entries()) };
      } else {
        result = await requestPinnedDestination(url, destination, method, allHeaders, payloadText, timeoutSignal);
      }
    } catch (error) {
      if (signal?.aborted || timeoutSignal.aborted) throw new Error("PROVIDER_TIMEOUT");
      throw new Error("PROVIDER_NETWORK_ERROR", { cause: error });
    }
    if (result.status < 200 || result.status >= 300) throw new Error(statusToErrorCode(result.status));
    let parsed: unknown;
    try { parsed = JSON.parse(result.body) as unknown; } catch { throw new Error("PROVIDER_RESPONSE_INVALID"); }
    if (!isRecord(parsed)) throw new Error("PROVIDER_RESPONSE_INVALID");
    return { payload: parsed, headers: result.headers };
  }

  /** Streaming POST. Yields parsed server-sent events as they arrive. */
  async *sse(url: URL, headers: Record<string, string>, body: unknown, signal?: AbortSignal): AsyncGenerator<SseEvent> {
    const destination = await this.destination(url);
    const timeoutSignal = this.signalFor(signal);
    const allHeaders = { "content-type": "application/json", accept: "text/event-stream", ...headers };
    let chunks: AsyncIterable<string>;
    try {
      if (this.options.fetcher) {
        const response = await this.options.fetcher(url, { method: "POST", redirect: "error", headers: allHeaders, signal: timeoutSignal, body: JSON.stringify(body) });
        if (response.status < 200 || response.status >= 300) throw new Error(statusToErrorCode(response.status));
        if (!response.body) throw new Error("PROVIDER_RESPONSE_INVALID");
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        chunks = (async function* () {
          for (;;) { const { done, value } = await reader.read(); if (done) return; yield decoder.decode(value, { stream: true }); }
        })();
      } else {
        chunks = await openPinnedStream(url, destination, allHeaders, JSON.stringify(body), timeoutSignal);
      }
      yield* parseSse(chunks);
    } catch (error) {
      if (error instanceof Error && /^PROVIDER_[A-Z_]+$/.test(error.message)) throw error;
      if (signal?.aborted || timeoutSignal.aborted) throw new Error("PROVIDER_TIMEOUT");
      throw new Error("PROVIDER_NETWORK_ERROR", { cause: error });
    }
  }
}

export async function* parseSse(chunks: AsyncIterable<string>): AsyncGenerator<SseEvent> {
  let buffer = "";
  let total = 0;
  const flush = (block: string): SseEvent | null => {
    let event: string | undefined; const data: string[] = [];
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const i = line.indexOf(":");
      const field = i === -1 ? line : line.slice(0, i);
      const value = i === -1 ? "" : line.slice(i + 1).replace(/^ /, "");
      if (field === "event") event = value; else if (field === "data") data.push(value);
    }
    return data.length ? { ...(event ? { event } : {}), data: data.join("\n") } : null;
  };
  for await (const chunk of chunks) {
    total += chunk.length;
    if (total > 16 * 1024 * 1024) throw new Error("PROVIDER_RESPONSE_TOO_LARGE");
    buffer += chunk.replace(/\r\n/g, "\n");
    let index: number;
    while ((index = buffer.indexOf("\n\n")) !== -1) {
      const event = flush(buffer.slice(0, index)); buffer = buffer.slice(index + 2);
      if (event) yield event;
    }
  }
  if (buffer.trim()) { const event = flush(buffer); if (event) yield event; }
}

async function openPinnedStream(url: URL, address: string, headers: Record<string, string>, body: string, signal: AbortSignal): Promise<AsyncIterable<string>> {
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  const pinnedLookup: LookupFunction = (_hostname, options, callback) => {
    const family = isIP(address);
    if (options.all) callback(null, [{ address, family }]); else callback(null, address, family);
  };
  return await new Promise((resolve, reject) => {
    const outgoing = request(url, { method: "POST", headers, lookup: pinnedLookup, agent: false, signal }, (incoming) => {
      const status = incoming.statusCode ?? 0;
      if (status < 200 || status >= 300) { incoming.resume(); reject(new Error(statusToErrorCode(status))); return; }
      incoming.setEncoding("utf8");
      resolve(incoming as unknown as AsyncIterable<string>);
    });
    outgoing.once("error", reject);
    outgoing.write(body);
    outgoing.end();
  });
}
