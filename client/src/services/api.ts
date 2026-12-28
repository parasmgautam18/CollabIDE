import type { ExecutionResult, ExecutionStatus, Language } from '../App';

export interface SubmitExecutionRequest {
  language: Language;
  code: string;
  roomId?: string;
}

export interface SubmitExecutionResponse {
  jobId: string;
  status: 'queued';
  submittedAt: string;
}

export interface ExecutionStatusResponse {
  jobId: string;
  status: Exclude<ExecutionStatus, 'idle'>;
  result?: ExecutionResult;
  error?: string;
}

interface ApiErrorBody {
  error?: string;
}

const API_BASE_URL = (
  (import.meta.env.VITE_API_URL as string | undefined) ?? ''
).replace(/\/+$/, '');

const MAX_POLL_DURATION_MS = 30_000;

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }

    const timer = window.setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    const onAbort = () => {
      window.clearTimeout(timer);
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function parseErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as ApiErrorBody;
    if (typeof body.error === 'string' && body.error.trim().length > 0) {
      return body.error;
    }
  } catch {
    // Fall back to HTTP status text when response body is not JSON.
  }
  return `Request failed with status ${response.status} ${response.statusText}`.trim();
}

export async function submitExecution(
  payload: SubmitExecutionRequest,
  signal?: AbortSignal
): Promise<SubmitExecutionResponse> {
  const response = await fetch(`${API_BASE_URL}/api/execute`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    throw new Error(await parseErrorMessage(response));
  }

  return (await response.json()) as SubmitExecutionResponse;
}

export async function getExecutionStatus(
  jobId: string,
  signal?: AbortSignal
): Promise<ExecutionStatusResponse> {
  const response = await fetch(
    `${API_BASE_URL}/api/status/${encodeURIComponent(jobId)}`,
    {
      method: 'GET',
      signal,
    }
  );

  if (!response.ok) {
    throw new Error(await parseErrorMessage(response));
  }

  return (await response.json()) as ExecutionStatusResponse;
}

export async function pollExecutionResult(
  jobId: string,
  options: {
    onStatusChange?: (status: 'queued' | 'running') => void;
    signal?: AbortSignal;
  } = {}
): Promise<ExecutionStatusResponse> {
  const startedAt = Date.now();
  let attempt = 0;

  while (Date.now() - startedAt < MAX_POLL_DURATION_MS) {
    const statusPayload = await getExecutionStatus(jobId, options.signal);

    if (statusPayload.status === 'queued' || statusPayload.status === 'running') {
      options.onStatusChange?.(statusPayload.status);
      const elapsed = Date.now() - startedAt;
      const delayMs = elapsed < 2_000 ? 250 : elapsed < 8_000 ? 500 : 1_000;
      attempt += 1;
      await sleepWithAbort(delayMs, options.signal);
      continue;
    }

    return statusPayload;
  }

  throw new Error(
    `Timed out waiting for execution worker after ${Math.round(
      MAX_POLL_DURATION_MS / 1000
    )}s (${attempt} checks). Verify Redis and the worker process are running.`
  );
}
