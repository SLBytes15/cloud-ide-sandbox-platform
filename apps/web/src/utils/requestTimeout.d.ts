export const DEFAULT_REQUEST_TIMEOUT_MS: number;

export function withRequestTimeout<T>(
  request: (signal: AbortSignal) => Promise<T>,
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<T>;
