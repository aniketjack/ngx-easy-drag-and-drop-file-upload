/** Supported storage targets. */
export type TargetType = 'server' | 's3' | 'azure' | 'cdn' | 'gdrive' | 'dropbox' | 'llm';

export const TARGET_TYPES: readonly TargetType[] = ['server', 's3', 'azure', 'cdn', 'gdrive', 'dropbox', 'llm'];

export interface TargetConfig {
  /** Where files go. Defaults to 'server'. */
  type: TargetType;
  /**
   * server / llm / cdn: the URL files are sent to (server, llm) or PUT to (cdn).
   * s3 / azure: unused if signEndpoint is set.
   */
  endpoint?: string;
  /**
   * s3 / azure: your backend endpoint that returns a presigned or SAS upload URL.
   * It is POSTed `{ name, size, type }` and must answer `{ uploadUrl, headers? }`.
   * Keeping secrets on the server means no cloud keys reach the browser.
   */
  signEndpoint?: string;
  /** server / llm: multipart field name for the file. Default "file". */
  fieldName?: string;
  /** Folder or key prefix, for example "uploads/2026/". Supports {name} and {date} placeholders. */
  prefix?: string;
  /** Extra request headers. */
  headers?: Record<string, string>;
  /** gdrive / dropbox: OAuth access token, or a function that returns one (for refresh flows). */
  token?: string | (() => string | Promise<string>);
  /** gdrive: optional parent folder id. */
  folderId?: string;
  /** dropbox: folder path, for example "/uploads". */
  dropboxFolder?: string;
}

export interface FileRules {
  /** Allowed extensions (".pdf") or MIME types ("image/*", "application/pdf"). Empty = any. */
  accept?: string[];
  /** Maximum number of files, including files already in the list. */
  maxFiles?: number;
  /** Maximum size of a single file in MB. */
  maxSizeMB?: number;
  /** Minimum size of a single file in KB (blocks empty files). */
  minSizeKB?: number;
  /** Maximum combined size of all files in MB. */
  maxTotalSizeMB?: number;
  /** Reject a file already in the list (same name, size and last-modified). Default false. */
  rejectDuplicates?: boolean;
}

export interface BulkOptions {
  /** Files uploaded in parallel. Default 3, max 10. */
  concurrency?: number;
  /** Retries per file after a failure. Default 2. */
  retries?: number;
  /** Base delay before a retry in ms; doubles each attempt. Default 500. */
  retryDelayMs?: number;
}

export interface UiLabels {
  dropHere: string;
  or: string;
  browse: string;
  upload: string;
  remove: string;
  retry: string;
  cancel: string;
  queued: string;
  uploading: string;
  done: string;
  failed: string;
  cancelled: string;
  rejected: string;
  summary: string;
}

export interface UiOptions {
  title: string;
  subtitle?: string;
  theme: 'light' | 'dark';
  /** 'list' shows rows with progress bars; 'grid' shows cards. */
  layout: 'list' | 'grid';
  showProgress: boolean;
  labels: UiLabels;
}

/** Full, normalized configuration. */
export interface UploadConfig {
  target: TargetConfig;
  files: FileRules;
  bulk: Required<BulkOptions>;
  ui: UiOptions;
  /** Start uploading as soon as files are added. Default true. */
  autoUpload: boolean;
}

/** Shape of the JSON you pass in. Every section is optional. */
export interface UploadConfigJson {
  target?: Partial<TargetConfig>;
  files?: FileRules;
  bulk?: BulkOptions;
  ui?: Partial<Omit<UiOptions, 'labels'>> & { labels?: Partial<UiLabels> };
  autoUpload?: boolean;
}

export interface UploadedFile {
  id: string;
  name: string;
  size: number;
  type: string;
  /** Final location: URL, object key, Drive file id link, or the endpoint. */
  location: string;
  /** Raw response body, for servers that return metadata. */
  response?: unknown;
}

export interface RejectedFile {
  file: File;
  code: 'type' | 'size' | 'min-size' | 'count' | 'total-size' | 'duplicate';
  reason: string;
}

export interface UploadFailure {
  name: string;
  error: string;
}
