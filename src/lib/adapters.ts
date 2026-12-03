import { TargetConfig, TargetType, UploadedFile } from './models';
import { expandTemplate, RequestPlan, send } from './transport';

export interface AdapterContext {
  signal?: AbortSignal;
  onProgress: (fraction: number) => void;
}

export interface StorageAdapter {
  readonly type: TargetType;
  upload(file: File, ctx: AdapterContext): Promise<UploadedFile>;
}

const OCTET_STREAM = 'application/octet-stream';
const DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable';
const DROPBOX_UPLOAD_URL = 'https://content.dropboxapi.com/2/files/upload';

/* ----------------------------------------------------------------------------
 * Pure request builders (unit-tested; no network)
 * -------------------------------------------------------------------------- */

/** Object key for a file: prefix (with {name}/{date} expanded) + file name. */
export function objectKey(fileName: string, prefix = '', now?: Date): string {
  const expanded = prefix ? expandTemplate(prefix, fileName, now) : '';
  const base = expanded && !expanded.endsWith('/') ? `${expanded}/` : expanded;
  return `${base}${fileName}`;
}

/** Multipart POST for the app server or an LLM ingestion endpoint. */
export function buildMultipartPlan(file: File, target: TargetConfig, now?: Date): RequestPlan {
  const form = new FormData();
  form.append(target.fieldName ?? 'file', file, file.name);
  if (target.prefix) form.append('key', objectKey(file.name, target.prefix, now));
  if (target.type === 'llm') form.append('purpose', 'rag');
  return {
    method: 'POST',
    url: requireEndpoint(target),
    headers: { ...(target.headers ?? {}) },
    body: form,
  };
}

/** Headers Azure Blob needs on a Put Blob request. */
export function azureBlobHeaders(file: File): Record<string, string> {
  return { 'x-ms-blob-type': 'BlockBlob', 'Content-Type': file.type || OCTET_STREAM };
}

/** Dropbox requires Dropbox-API-Arg to be ASCII, so non-ASCII characters are escaped. */
export function dropboxApiArg(path: string): string {
  return JSON.stringify({ path, mode: 'add', autorename: true, mute: false }).replace(
    /[\u007f-￿]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

export function dropboxPath(fileName: string, folder = ''): string {
  return '/' + [folder.replace(/^\/+|\/+$/g, ''), fileName].filter(Boolean).join('/');
}

/** Metadata body for creating a resumable Google Drive upload session. */
export function driveMetadata(fileName: string, folderId?: string): string {
  return JSON.stringify(folderId ? { name: fileName, parents: [folderId] } : { name: fileName });
}

/** CDN URL: base + object key, with each path segment encoded. */
export function cdnUrl(base: string, key: string): string {
  return `${base.replace(/\/+$/, '')}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

function requireEndpoint(target: TargetConfig): string {
  if (!target.endpoint) throw new Error(`target.endpoint is required for "${target.type}"`);
  return target.endpoint;
}

async function resolveToken(token: TargetConfig['token']): Promise<string> {
  const value = typeof token === 'function' ? await token() : token;
  if (!value) throw new Error('No access token. Set target.token or return one from the token function.');
  return value;
}

function parseJson(body: string): unknown {
  if (!body) return undefined;
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

/* ----------------------------------------------------------------------------
 * Adapters
 * -------------------------------------------------------------------------- */

/** App server (default), and LLM ingestion: multipart POST to your endpoint. */
class MultipartAdapter implements StorageAdapter {
  constructor(
    readonly type: 'server' | 'llm',
    private readonly target: TargetConfig,
  ) {}

  async upload(file: File, ctx: AdapterContext): Promise<UploadedFile> {
    const plan = buildMultipartPlan(file, this.target);
    const res = await send(plan, { onProgress: ctx.onProgress, signal: ctx.signal });
    const response = parseJson(res.body);
    const url = response && typeof response === 'object' && 'url' in response && typeof (response as { url: unknown }).url === 'string'
      ? (response as { url: string }).url
      : plan.url;
    return toResult(file, url, response);
  }
}

/** S3 and Azure Blob: your backend signs a URL, then the browser PUTs the file straight to storage. */
class SignedPutAdapter implements StorageAdapter {
  constructor(
    readonly type: 's3' | 'azure',
    private readonly target: TargetConfig,
  ) {}

  async upload(file: File, ctx: AdapterContext): Promise<UploadedFile> {
    const signUrl = this.target.signEndpoint;
    if (!signUrl) throw new Error(`target.signEndpoint is required for "${this.type}"`);

    const key = objectKey(file.name, this.target.prefix);
    const signRes = await fetch(signUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(this.target.headers ?? {}) },
      body: JSON.stringify({ name: file.name, key, size: file.size, type: file.type }),
      signal: ctx.signal,
    });
    if (!signRes.ok) throw new Error(`Signing failed: HTTP ${signRes.status}`);
    const signed = (await signRes.json()) as { uploadUrl?: unknown; headers?: Record<string, string> };
    if (typeof signed.uploadUrl !== 'string') throw new Error('Signing response is missing uploadUrl');

    const defaults = this.type === 'azure' ? azureBlobHeaders(file) : { 'Content-Type': file.type || OCTET_STREAM };
    await send(
      { method: 'PUT', url: signed.uploadUrl, headers: { ...defaults, ...(signed.headers ?? {}) }, body: file },
      { onProgress: ctx.onProgress, signal: ctx.signal },
    );
    return toResult(file, signed.uploadUrl.split('?')[0], undefined, key);
  }
}

/** CDN or any origin that accepts PUT at a URL you control. */
class CdnAdapter implements StorageAdapter {
  readonly type = 'cdn' as const;
  constructor(private readonly target: TargetConfig) {}

  async upload(file: File, ctx: AdapterContext): Promise<UploadedFile> {
    const key = objectKey(file.name, this.target.prefix);
    const url = cdnUrl(requireEndpoint(this.target), key);
    await send(
      { method: 'PUT', url, headers: { 'Content-Type': file.type || OCTET_STREAM, ...(this.target.headers ?? {}) }, body: file },
      { onProgress: ctx.onProgress, signal: ctx.signal },
    );
    return toResult(file, url, undefined, key);
  }
}

/** Google Drive: resumable upload session, then the file bytes. Needs an OAuth token. */
class GoogleDriveAdapter implements StorageAdapter {
  readonly type = 'gdrive' as const;
  constructor(private readonly target: TargetConfig) {}

  async upload(file: File, ctx: AdapterContext): Promise<UploadedFile> {
    const token = await resolveToken(this.target.token);
    const session = await send(
      {
        method: 'POST',
        url: DRIVE_UPLOAD_URL,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': file.type || OCTET_STREAM,
          'X-Upload-Content-Length': String(file.size),
        },
        body: driveMetadata(file.name, this.target.folderId),
      },
      { signal: ctx.signal },
    );
    const sessionUrl = session.headers('Location');
    if (!sessionUrl) throw new Error('Google Drive did not return an upload session URL');

    const res = await send(
      { method: 'PUT', url: sessionUrl, headers: { 'Content-Type': file.type || OCTET_STREAM }, body: file },
      { onProgress: ctx.onProgress, signal: ctx.signal },
    );
    const created = parseJson(res.body) as { id?: string } | undefined;
    const location = created?.id ? `https://drive.google.com/file/d/${created.id}/view` : sessionUrl;
    return toResult(file, location, created);
  }
}

/** Dropbox: simple upload (up to 150 MB per file). Needs an OAuth token. */
class DropboxAdapter implements StorageAdapter {
  readonly type = 'dropbox' as const;
  constructor(private readonly target: TargetConfig) {}

  async upload(file: File, ctx: AdapterContext): Promise<UploadedFile> {
    const token = await resolveToken(this.target.token);
    const path = dropboxPath(file.name, this.target.dropboxFolder);
    const res = await send(
      {
        method: 'POST',
        url: DROPBOX_UPLOAD_URL,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': OCTET_STREAM,
          'Dropbox-API-Arg': dropboxApiArg(path),
        },
        body: file,
      },
      { onProgress: ctx.onProgress, signal: ctx.signal },
    );
    const meta = parseJson(res.body) as { path_display?: string } | undefined;
    return toResult(file, meta?.path_display ?? path, meta);
  }
}

function toResult(file: File, location: string, response?: unknown, key?: string): UploadedFile {
  return {
    id: newId(),
    name: key ?? file.name,
    size: file.size,
    type: file.type,
    location,
    response,
  };
}

function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Picks the adapter for a target type. */
export function createAdapter(target: TargetConfig): StorageAdapter {
  switch (target.type) {
    case 'server':
    case 'llm':
      return new MultipartAdapter(target.type, target);
    case 's3':
    case 'azure':
      return new SignedPutAdapter(target.type, target);
    case 'cdn':
      return new CdnAdapter(target);
    case 'gdrive':
      return new GoogleDriveAdapter(target);
    case 'dropbox':
      return new DropboxAdapter(target);
  }
}
