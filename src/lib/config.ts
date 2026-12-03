import { TARGET_TYPES, TargetConfig, UploadConfig, UploadConfigJson, UiLabels } from './models';

export const DEFAULT_LABELS: UiLabels = {
  dropHere: 'Drag and drop files here',
  or: 'or',
  browse: 'Browse files',
  upload: 'Upload',
  remove: 'Remove',
  retry: 'Retry',
  cancel: 'Cancel',
  queued: 'Queued',
  uploading: 'Uploading',
  done: 'Uploaded',
  failed: 'Failed',
  cancelled: 'Cancelled',
  rejected: 'Not added',
  summary: '{count} file(s) • {size}',
};

export const DEFAULT_CONFIG: UploadConfig = {
  target: { type: 'server', endpoint: '/api/upload', fieldName: 'file' },
  files: { rejectDuplicates: false },
  bulk: { concurrency: 3, retries: 2, retryDelayMs: 500 },
  ui: {
    title: 'Upload files',
    theme: 'light',
    layout: 'list',
    showProgress: true,
    labels: DEFAULT_LABELS,
  },
  autoUpload: true,
};

/** Dropbox's simple upload endpoint accepts at most 150 MB per request. */
export const DROPBOX_SIMPLE_UPLOAD_LIMIT_MB = 150;

export class UploadConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid upload config:\n- ${problems.join('\n- ')}`);
    this.name = 'UploadConfigError';
  }
}

/**
 * Validates a JSON config and returns a complete config with defaults applied.
 * Throws UploadConfigError listing every problem found, not just the first.
 */
export function parseUploadConfig(json: UploadConfigJson | null | undefined): UploadConfig {
  const input: UploadConfigJson = json ?? {};
  const problems: string[] = [];

  // Server defaults only apply when the target is the server (or unspecified).
  // Otherwise a CDN or LLM target would silently inherit the default endpoint.
  const given = input.target ?? {};
  const isServer = given.type === undefined || given.type === 'server';
  const target = {
    type: given.type ?? 'server',
    ...(isServer ? { endpoint: DEFAULT_CONFIG.target.endpoint, fieldName: DEFAULT_CONFIG.target.fieldName } : {}),
    ...given,
  } as TargetConfig;
  if (!TARGET_TYPES.includes(target.type)) {
    problems.push(`target.type must be one of: ${TARGET_TYPES.join(', ')}`);
  }

  switch (target.type) {
    case 'server':
    case 'llm':
    case 'cdn':
      if (!target.endpoint) problems.push(`target.endpoint is required for "${target.type}"`);
      break;
    case 's3':
    case 'azure':
      if (!target.signEndpoint) problems.push(`target.signEndpoint is required for "${target.type}" (your backend returns the signed URL)`);
      break;
    case 'gdrive':
    case 'dropbox':
      if (!target.token) problems.push(`target.token is required for "${target.type}"`);
      break;
  }

  const files = { ...DEFAULT_CONFIG.files, ...(input.files ?? {}) };
  checkNonNegative(files.maxFiles, 'files.maxFiles', problems);
  checkNonNegative(files.maxSizeMB, 'files.maxSizeMB', problems);
  checkNonNegative(files.minSizeKB, 'files.minSizeKB', problems);
  checkNonNegative(files.maxTotalSizeMB, 'files.maxTotalSizeMB', problems);
  if (files.accept !== undefined) {
    for (const entry of files.accept) {
      if (!/^\.[\w.-]+$/.test(entry) && !/^[\w.+-]+\/([\w.+-]+|\*)$/.test(entry)) {
        problems.push(`files.accept entry "${entry}" must be an extension (".pdf") or MIME type ("image/*")`);
      }
    }
  }

  if (target.type === 'dropbox') {
    const limit = files.maxSizeMB ?? DROPBOX_SIMPLE_UPLOAD_LIMIT_MB;
    if (limit > DROPBOX_SIMPLE_UPLOAD_LIMIT_MB) {
      problems.push(`files.maxSizeMB must be ≤ ${DROPBOX_SIMPLE_UPLOAD_LIMIT_MB} for dropbox (simple upload limit)`);
    }
    files.maxSizeMB = Math.min(limit, DROPBOX_SIMPLE_UPLOAD_LIMIT_MB);
  }

  const bulk = { ...DEFAULT_CONFIG.bulk, ...(input.bulk ?? {}) };
  if (!Number.isInteger(bulk.concurrency) || bulk.concurrency < 1 || bulk.concurrency > 10) {
    problems.push('bulk.concurrency must be an integer from 1 to 10');
  }
  checkNonNegative(bulk.retries, 'bulk.retries', problems);
  checkNonNegative(bulk.retryDelayMs, 'bulk.retryDelayMs', problems);

  const ui = {
    ...DEFAULT_CONFIG.ui,
    ...(input.ui ?? {}),
    labels: { ...DEFAULT_LABELS, ...(input.ui?.labels ?? {}) },
  };
  if (ui.theme !== 'light' && ui.theme !== 'dark') problems.push('ui.theme must be "light" or "dark"');
  if (ui.layout !== 'list' && ui.layout !== 'grid') problems.push('ui.layout must be "list" or "grid"');

  if (problems.length > 0) throw new UploadConfigError(problems);

  return {
    target,
    files,
    bulk: bulk as UploadConfig['bulk'],
    ui,
    autoUpload: input.autoUpload ?? DEFAULT_CONFIG.autoUpload,
  };
}

function checkNonNegative(value: number | undefined, path: string, problems: string[]): void {
  if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
    problems.push(`${path} must be a number ≥ 0`);
  }
}
