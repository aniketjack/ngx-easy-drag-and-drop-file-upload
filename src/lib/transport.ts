/** A single HTTP request, built by an adapter and sent by `send`. */
export interface RequestPlan {
  method: 'POST' | 'PUT';
  url: string;
  headers: Record<string, string>;
  body: Blob | FormData | string;
}

export interface SendResult {
  status: number;
  headers: (name: string) => string | null;
  body: string;
}

export interface SendOptions {
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

/**
 * Sends a request with XMLHttpRequest, which is the only browser API that
 * reports upload progress. Rejects on network errors, on abort, and on non-2xx status.
 */
export function send(plan: RequestPlan, options: SendOptions = {}): Promise<SendResult> {
  return new Promise<SendResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const { signal, onProgress } = options;

    const onAbort = () => xhr.abort();
    if (signal?.aborted) return reject(abortError());
    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.open(plan.method, plan.url, true);
    for (const [key, value] of Object.entries(plan.headers)) {
      xhr.setRequestHeader(key, value);
    }

    if (onProgress) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
      };
    }

    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      const result: SendResult = {
        status: xhr.status,
        headers: (name) => xhr.getResponseHeader(name),
        body: xhr.responseText,
      };
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(1);
        resolve(result);
      } else {
        reject(new Error(`HTTP ${xhr.status}${xhr.statusText ? ' ' + xhr.statusText : ''}`));
      }
    };
    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Network error'));
    };
    xhr.onabort = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(abortError());
    };

    xhr.send(plan.body);
  });
}

function abortError(): Error {
  const error = new Error('Upload cancelled');
  error.name = 'AbortError';
  return error;
}

/** Replaces {name}, {date} and {timestamp} in a prefix or key template. */
export function expandTemplate(template: string, name: string, now: Date = new Date()): string {
  const date = now.toISOString().slice(0, 10);
  return template
    .replace(/\{name\}/g, name)
    .replace(/\{date\}/g, date)
    .replace(/\{timestamp\}/g, String(now.getTime()));
}
