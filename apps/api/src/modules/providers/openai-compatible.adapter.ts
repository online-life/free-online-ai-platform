import type {
  ProviderAdapter,
  ProviderExecutionRequest,
  ProviderExecutionResult,
  ProviderStreamEvent,
  FreeLLMAPIUsageSnapshot,
} from "./provider.types";
import {
  array, defaultResolveHost, isLoopbackHost, isRecord, object,
  requestPinnedDestination, resolveSafeProviderDestination, SafeHttpClient,
} from "./safe-http";
import type { FetchLike } from "./safe-http";

export class OpenAICompatibleAdapter implements ProviderAdapter {
  readonly providerKey: string;
  private readonly operations = new Set(["CHAT", "STRUCTURED", "EMBEDDINGS", "CHAT_STREAM", "IMAGE"]);
  private readonly baseUrl: URL;

  constructor(
    providerKey: string,
    baseUrl: string,
    private readonly fetcher?: FetchLike,
    private readonly options: {
      authenticationType?: "BEARER" | "NONE";
      customHeaders?: Record<string, string>;
      allowLocal?: boolean;
      modelDiscoveryQuery?: Record<string, string>;
      usageSnapshot?: boolean;
    } = {},
    private readonly resolveHost: (hostname: string) => Promise<string[]> = defaultResolveHost,
  ) {
    if (!/^[a-z0-9._-]{2,100}$/.test(providerKey)) {
      throw new Error("PROVIDER_KEY_INVALID");
    }
    const url = new URL(baseUrl);
    const localEndpoint = isLoopbackHost(url.hostname);
    if (localEndpoint && options.allowLocal !== true) throw new Error("PROVIDER_LOCAL_ENDPOINT_NOT_ALLOWED");
    if (url.protocol !== "https:" && !(url.protocol === "http:" && localEndpoint && options.allowLocal === true)) {
      throw new Error("PROVIDER_URL_MUST_USE_HTTPS");
    }
    if (url.username || url.password || url.hash || url.search) {
      throw new Error("PROVIDER_URL_INVALID");
    }
    if (!optionsSafeHeaders(this.options.customHeaders ?? {})) {
      throw new Error("PROVIDER_HEADERS_INVALID");
    }
    this.providerKey = providerKey;
    url.pathname = url.pathname.replace(/\/$/, "");
    this.baseUrl = url;
  }

  async execute(
    request: ProviderExecutionRequest,
    credential: string,
  ): Promise<ProviderExecutionResult> {
    if (this.options.authenticationType !== "NONE" && !credential.trim()) {
      throw new Error("PROVIDER_CREDENTIAL_MISSING");
    }

    if (request.operation === "CHAT" || request.operation === "STRUCTURED") {
      if (!request.messages?.length) throw new Error("PROVIDER_MESSAGES_REQUIRED");
      const parameters = { ...request.parameters };
      if (request.operation === "STRUCTURED" && parameters.response_format === undefined) {
        parameters.response_format = { type: "json_object" };
      }
      const envelope = await this.request("chat/completions", {
        model: request.model,
        messages: request.messages,
        ...parameters,
      }, credential, request.signal);
      const response = envelope.payload;
      const choice = object(array(object(response).choices)[0]);
      const message = object(choice.message);
      const usage = object(response.usage);
      const normalizedUsage = numericUsage(usage);
      const routing = normalizeRoutingMetadata(envelope.headers);
      return {
        output: message.content ?? message,
        ...(typeof response.id === "string" ? { providerRequestId: response.id } : {}),
        ...(typeof choice.finish_reason === "string" ? { finishReason: choice.finish_reason } : {}),
        ...(normalizedUsage ? { usage: normalizedUsage } : {}),
        ...(routing ? { routing } : {}),
      };
    }

    if (request.operation === "IMAGE") {
      if (typeof request.input !== "string" || !request.input.trim() || request.input.length > 4000) throw new Error("PROVIDER_INPUT_REQUIRED");
      const body: Record<string, unknown> = { model: request.model, prompt: request.input };
      const p = request.parameters;
      for (const key of Object.keys(p)) if (!["n", "size", "response_format", "quality", "style"].includes(key)) throw new Error("PROVIDER_PARAMETER_UNSUPPORTED");
      if (p.n !== undefined) { if (typeof p.n !== "number" || !Number.isInteger(p.n) || p.n < 1 || p.n > 4) throw new Error("PROVIDER_PARAMETER_UNSUPPORTED"); body.n = p.n; }
      if (p.size !== undefined) { if (typeof p.size !== "string" || !/^\d{2,4}x\d{2,4}$/.test(p.size)) throw new Error("PROVIDER_PARAMETER_UNSUPPORTED"); body.size = p.size; }
      if (p.response_format !== undefined) { if (p.response_format !== "url" && p.response_format !== "b64_json") throw new Error("PROVIDER_PARAMETER_UNSUPPORTED"); body.response_format = p.response_format; }
      for (const key of ["quality", "style"]) if (p[key] !== undefined) { if (typeof p[key] !== "string" || !/^[a-z0-9_-]{1,30}$/i.test(p[key] as string)) throw new Error("PROVIDER_PARAMETER_UNSUPPORTED"); body[key] = p[key]; }
      const envelope = await this.request("images/generations", body, credential, request.signal);
      const images = array(envelope.payload.data).map((item) => { const o = object(item); return typeof o.b64_json === "string" ? { b64_json: o.b64_json } : typeof o.url === "string" ? { url: o.url } : null; }).filter(Boolean);
      if (!images.length) throw new Error("PROVIDER_RESPONSE_INVALID");
      const routing = normalizeRoutingMetadata(envelope.headers);
      return { output: images, ...(routing ? { routing } : {}) };
    }

    if (request.operation === "EMBEDDINGS") {
      if (request.input === undefined) throw new Error("PROVIDER_INPUT_REQUIRED");
      const envelope = await this.request("embeddings", {
        model: request.model,
        input: request.input,
        ...request.parameters,
      }, credential, request.signal);
      const response = envelope.payload;
      const usage = object(response.usage);
      const normalizedUsage = numericUsage(usage);
      const routing = normalizeRoutingMetadata(envelope.headers);
      return {
        output: array(response.data).map((item) => object(item).embedding),
        ...(typeof response.id === "string" ? { providerRequestId: response.id } : {}),
        ...(normalizedUsage ? { usage: normalizedUsage } : {}),
        ...(routing ? { routing } : {}),
      };
    }

    throw new Error("PROVIDER_OPERATION_UNSUPPORTED");
  }

  async *executeStream(request: ProviderExecutionRequest, credential: string): AsyncGenerator<ProviderStreamEvent> {
    if (this.options.authenticationType !== "NONE" && !credential.trim()) throw new Error("PROVIDER_CREDENTIAL_MISSING");
    if (!request.messages?.length) throw new Error("PROVIDER_MESSAGES_REQUIRED");
    const http = new SafeHttpClient({ allowLocal: this.options.allowLocal === true, fetcher: this.fetcher, resolveHost: this.resolveHost, timeoutMs: 120_000 });
    const headers = {
      ...this.options.customHeaders,
      ...(this.options.authenticationType === "NONE" ? {} : { authorization: `Bearer ${credential}` }),
    };
    const url = new URL(`${this.baseUrl.toString().replace(/\/$/, "")}/chat/completions`);
    let finish: string | undefined; let id: string | undefined; let usage: ProviderExecutionResult["usage"];
    for await (const event of http.sse(url, headers, { model: request.model, messages: request.messages, ...request.parameters, stream: true, stream_options: { include_usage: true } }, request.signal)) {
      if (event.data === "[DONE]") break;
      let chunk: Record<string, unknown>;
      try { chunk = object(JSON.parse(event.data) as unknown); } catch { continue; }
      if (typeof chunk.id === "string") id = chunk.id;
      const choice = object(array(chunk.choices)[0]);
      const delta = object(choice.delta).content;
      if (typeof delta === "string" && delta) yield { type: "delta", text: delta };
      if (typeof choice.finish_reason === "string") finish = choice.finish_reason;
      const u = numericUsage(object(chunk.usage));
      if (u) usage = u;
    }
    yield { type: "done", ...(finish ? { finishReason: finish } : {}), ...(id ? { providerRequestId: id } : {}), ...(usage ? { usage } : {}) };
  }

  supports(operation: string): boolean {
    return this.operations.has(operation);
  }

  async discoverModels(credential: string, signal?: AbortSignal): Promise<string[]> {
    const query = new URLSearchParams(this.options.modelDiscoveryQuery ?? {}).toString();
    const response = await this.request(`models${query ? `?${query}` : ""}`, undefined, credential, signal, "GET");
    return array(response.payload.data)
      .map((model) => object(model).id)
      .filter((id): id is string => typeof id === "string");
  }

  async listModels(credential: string, signal?: AbortSignal) {
    return this.discoverModels(credential, signal);
  }

  async getUsage(credential: string, signal?: AbortSignal): Promise<FreeLLMAPIUsageSnapshot> {
    if (this.options.usageSnapshot !== true) throw new Error("PROVIDER_USAGE_UNSUPPORTED");
    let envelope;
    try {
      envelope = await this.request("usage", undefined, credential, signal, "GET");
    } catch (error) {
      // Public FreeLLMAPI releases do not document this endpoint: a rejection means "not offered", not a failure.
      if (error instanceof Error && error.message === "PROVIDER_REQUEST_REJECTED") throw new Error("PROVIDER_USAGE_UNSUPPORTED");
      throw error;
    }
    return parseFreeLLMAPIUsage(envelope.payload);
  }

  private async request(
    path: string,
    body: unknown,
    credential: string,
    signal?: AbortSignal,
    method: "GET" | "POST" = "POST",
  ): Promise<{ payload: Record<string, unknown>; headers: Record<string, string> }> {
    const url = new URL(`${this.baseUrl.toString().replace(/\/$/, "")}/${path}`);
    let destination: string;
    try {
      const addresses = await resolveSafeProviderDestination(url, this.resolveHost, this.options.allowLocal === true);
      destination = addresses[0]!;
    } catch (error) {
      if (error instanceof Error && error.message === "PROVIDER_DESTINATION_NOT_ALLOWED") throw error;
      throw new Error("PROVIDER_DNS_RESOLUTION_FAILED");
    }
    const headers = {
      ...this.options.customHeaders,
      ...(this.options.authenticationType === "NONE" ? {} : { authorization: `Bearer ${credential}` }),
      ...(method === "POST" ? { "content-type": "application/json" } : {}),
    };
    const timeoutSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000);
    let status: number;
    let responseBody: string;
    let responseHeaders: Record<string, string> = {};
    try {
      if (this.fetcher) {
        const response = await this.fetcher(url, {
          method, redirect: "error", headers, signal: timeoutSignal,
          ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
        });
        status = response.status;
        responseBody = await response.text();
        responseHeaders = Object.fromEntries(response.headers.entries());
      } else {
        const response = await requestPinnedDestination(url, destination, method, headers, method === "POST" ? JSON.stringify(body) : undefined, timeoutSignal);
        status = response.status;
        responseBody = response.body;
        responseHeaders = response.headers;
      }
    } catch (error) {
      if (signal?.aborted || timeoutSignal.aborted) throw new Error("PROVIDER_TIMEOUT");
      throw new Error("PROVIDER_NETWORK_ERROR", { cause: error });
    }

    if (status < 200 || status >= 300) {
      const statusCode = status === 401 || status === 403
        ? "PROVIDER_AUTHENTICATION_FAILED"
        : status === 429
          ? "PROVIDER_RATE_LIMITED"
          : status >= 500
            ? "PROVIDER_UPSTREAM_UNAVAILABLE"
            : "PROVIDER_REQUEST_REJECTED";
      throw new Error(statusCode);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(responseBody) as unknown;
    } catch {
      throw new Error("PROVIDER_RESPONSE_INVALID");
    }
    if (!isRecord(parsed)) throw new Error("PROVIDER_RESPONSE_INVALID");
    return { payload: parsed, headers: responseHeaders };
  }
}

function parseFreeLLMAPIUsage(value: Record<string, unknown>): FreeLLMAPIUsageSnapshot {
  const month = value.month, resetsAt = value.resetsAt, requests = value.requests, tokens = value.tokens;
  if (typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
      typeof resetsAt !== "string" || !Number.isFinite(Date.parse(resetsAt)) ||
      !Number.isSafeInteger(requests) || (requests as number) < 0 ||
      !Number.isSafeInteger(tokens) || (tokens as number) < 0 ||
      !Array.isArray(value.byPlatform) || !Array.isArray(value.byKey) ||
      value.byPlatform.length > 500 || value.byKey.length > 5000) throw new Error("PROVIDER_USAGE_RESPONSE_INVALID");
  const byPlatform = value.byPlatform.map((entry) => {
    const row = object(entry);
    if (typeof row.platform !== "string" || row.platform.length > 120 ||
        !Number.isSafeInteger(row.requests) || (row.requests as number) < 0 ||
        !Number.isSafeInteger(row.tokens) || (row.tokens as number) < 0) throw new Error("PROVIDER_USAGE_RESPONSE_INVALID");
    return { platform: row.platform, requests: row.requests as number, tokens: row.tokens as number };
  });
  const byKey = value.byKey.map((entry) => {
    const row = object(entry);
    const validCap = (item: unknown) => item === null || (Number.isSafeInteger(item) && (item as number) >= 0);
    if (!Number.isSafeInteger(row.keyId) || (row.keyId as number) < 0 ||
        typeof row.platform !== "string" || row.platform.length > 120 ||
        typeof row.label !== "string" || row.label.length > 200 || typeof row.enabled !== "boolean" ||
        !Number.isSafeInteger(row.requests) || (row.requests as number) < 0 ||
        !Number.isSafeInteger(row.tokens) || (row.tokens as number) < 0 ||
        !validCap(row.requestCap) || !validCap(row.tokenCap)) throw new Error("PROVIDER_USAGE_RESPONSE_INVALID");
    return {
      keyId: row.keyId as number, platform: row.platform, label: row.label, enabled: row.enabled,
      requests: row.requests as number, tokens: row.tokens as number,
      requestCap: row.requestCap as number | null, tokenCap: row.tokenCap as number | null,
    };
  });
  return { month, resetsAt, requests: requests as number, tokens: tokens as number, byPlatform, byKey };
}

function numericUsage(usage: Record<string, unknown>) {
  const result = {
    ...(typeof usage.prompt_tokens === "number" ? { inputTokens: usage.prompt_tokens } : {}),
    ...(typeof usage.completion_tokens === "number" ? { outputTokens: usage.completion_tokens } : {}),
    ...(typeof usage.total_tokens === "number" ? { totalTokens: usage.total_tokens } : {}),
  };
  return Object.keys(result).length ? result : undefined;
}

function optionsSafeHeaders(headers: Record<string, string>): boolean {
  return Object.entries(headers).every(([name, value]) =>
    !/(authorization|api[-_]?key|token|secret|cookie|host|content-length|content-type|connection|transfer-encoding|proxy)/i.test(name) &&
    !/[\r\n]/.test(value),
  );
}


function normalizeRoutingMetadata(headers: Record<string, string>) {
  const routedVia = safeRoutingHeader(headers["x-routed-via"], 200);
  const fallbackTrail = safeFallbackTrail(headers["x-fallback-trail"], 1000);
  const rawAttempts = headers["x-fallback-attempts"];
  const fallbackAttempts = rawAttempts !== undefined && /^\d{1,2}$/.test(rawAttempts)
    ? Number(rawAttempts)
    : undefined;
  const boundedFallbackAttempts = fallbackAttempts !== undefined && fallbackAttempts <= 20
    ? fallbackAttempts
    : undefined;
  const result = {
    ...(routedVia ? { routedVia } : {}),
    ...(boundedFallbackAttempts !== undefined ? { fallbackAttempts: boundedFallbackAttempts } : {}),
    ...(fallbackTrail ? { fallbackTrail } : {}),
  };
  return Object.keys(result).length ? result : undefined;
}

function safeRoutingHeader(value: string | undefined, maxLength: number): string | undefined {
  if (!value) return undefined;
  const normalized = value.trim();
  if (normalized.length > maxLength || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(normalized)) return undefined;
  return normalized;
}

function safeFallbackTrail(value: string | undefined, maxLength: number): string | undefined {
  if (!value) return undefined;
  const normalized = value.trim();
  if (normalized.length > maxLength ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*(?:\s*(?:,|->)\s*[a-zA-Z0-9][a-zA-Z0-9._:/-]*)*$/.test(normalized)) {
    return undefined;
  }
  return normalized;
}
