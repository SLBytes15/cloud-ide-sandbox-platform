export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export async function withRequestTimeout(
  request,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  signal,
) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('timeoutMs must be a positive safe integer.');
  }

  const controller = new AbortController();
  let timedOut = false;
  let timeoutId;
  const abortRequest = () => controller.abort();

  if (signal?.aborted) {
    controller.abort();
  } else {
    signal?.addEventListener('abort', abortRequest, { once: true });
  }

  try {
    const requestPromise = Promise.resolve().then(() => request(controller.signal));
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new Error(`Request timed out after ${timeoutMs} ms.`));
      }, timeoutMs);
    });

    return await Promise.race([requestPromise, timeoutPromise]);
  } catch (error) {
    if (timedOut) {
      throw new Error(`Request timed out after ${timeoutMs} ms.`);
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', abortRequest);
  }
}
