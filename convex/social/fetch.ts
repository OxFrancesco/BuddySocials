"use node";

export type FetchRetryOptions = {
  timeoutMs?: number;
  maxAttempts?: number;
  signal?: AbortSignal;
};

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RETRY_AFTER_MS = 3_000;

function retryAfterMs(headers: Headers, now: number): number | undefined {
  const retryAfter = headers.get("retry-after");
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    if (retryAfter.trim() !== "" && Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
    const at = Date.parse(retryAfter);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  const reset = headers.get("x-rate-limit-reset");
  if (reset !== null) {
    const epochSeconds = Number(reset);
    if (Number.isFinite(epochSeconds) && epochSeconds > 0) return Math.max(0, epochSeconds * 1000 - now);
  }
  return undefined;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function combinedSignal(timeoutMs: number, parent?: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("Request timed out", "TimeoutError")), timeoutMs);
  const onParentAbort = () => controller.abort(parent?.reason ?? new DOMException("Request aborted", "AbortError"));
  if (parent) {
    if (parent.aborted) onParentAbort();
    else parent.addEventListener("abort", onParentAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}

/**
 * Bounded fetch with per-request timeout and jittered retries for safe GET/HEAD reads.
 * Non-idempotent requests (POST/PUT/DELETE) still get a hard timeout but never auto-retry.
 */
export async function fetchWithRetry(
  url: string | URL,
  init: RequestInit = {},
  options: FetchRetryOptions = {},
): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  const safe = method === "GET" || method === "HEAD";
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxAttempts = safe ? Math.max(1, Math.min(4, options.maxAttempts ?? 3)) : 1;
  const parent = options.signal ?? init.signal ?? undefined;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (parent?.aborted) throw parent.reason ?? new DOMException("Request aborted", "AbortError");
    const { signal, cleanup } = combinedSignal(timeoutMs, parent);
    try {
      const response = await fetch(url, { ...init, signal });
      cleanup();
      const retryableStatus = response.status === 429 || (response.status >= 500 && response.status < 600);
      if (!safe || !retryableStatus || attempt >= maxAttempts) {
        return response;
      }
      const headerDelay = retryAfterMs(response.headers, Date.now());
      if (response.status === 429 && headerDelay !== undefined && headerDelay > MAX_RETRY_AFTER_MS) {
        // Don't burn action wall-clock waiting out a long rate-limit window.
        return response;
      }
      void response.body?.cancel().catch(() => undefined);
      const base = Math.min(300 * 2 ** (attempt - 1), 2_000);
      const delay = headerDelay !== undefined ? Math.min(headerDelay, MAX_RETRY_AFTER_MS) : Math.round(base * (0.6 + Math.random() * 0.6));
      await sleep(delay, parent);
    } catch (error) {
      cleanup();
      lastError = error;
      if (parent?.aborted || !safe || attempt >= maxAttempts) throw error;
      const delay = Math.round(Math.min(300 * 2 ** (attempt - 1), 2_000) * (0.6 + Math.random() * 0.6));
      await sleep(delay, parent);
    }
  }
  throw lastError ?? new Error("Request failed.");
}
