import { describe, expect, it, vi } from 'vitest';
import { parseUploadConfig, UploadConfigError, DEFAULT_CONFIG } from './config';
import {
  azureBlobHeaders,
  buildMultipartPlan,
  cdnUrl,
  driveMetadata,
  dropboxApiArg,
  dropboxPath,
  objectKey,
} from './adapters';
import { matchesAccept, validateFiles, formatBytes } from './validation';
import { runQueue, withRetries } from './queue';
import { expandTemplate } from './transport';

const file = (name: string, size = 10, type = '', lastModified = 1) => {
  const f = new File(['x'.repeat(size)], name, { type, lastModified });
  return f;
};

describe('parseUploadConfig', () => {
  it('uses the server default when no target is given', () => {
    const config = parseUploadConfig({});
    expect(config.target.type).toBe('server');
    expect(config.target.endpoint).toBe(DEFAULT_CONFIG.target.endpoint);
    expect(config.bulk.concurrency).toBe(3);
    expect(config.autoUpload).toBe(true);
  });

  it('parses a full JSON config and keeps the given values', () => {
    const config = parseUploadConfig({
      target: { type: 's3', signEndpoint: '/api/sign', prefix: 'uploads/{date}/' },
      files: { accept: ['.pdf', 'image/*'], maxSizeMB: 20, maxFiles: 10 },
      bulk: { concurrency: 5, retries: 1 },
      ui: { title: 'Docs', theme: 'dark', labels: { upload: 'Send' } },
      autoUpload: false,
    });
    expect(config.target.type).toBe('s3');
    expect(config.files.maxSizeMB).toBe(20);
    expect(config.bulk.concurrency).toBe(5);
    expect(config.bulk.retryDelayMs).toBe(500);
    expect(config.ui.labels.upload).toBe('Send');
    expect(config.ui.labels.browse).toBe('Browse files');
    expect(config.autoUpload).toBe(false);
  });

  it('reports every problem at once', () => {
    let caught: unknown;
    try {
      parseUploadConfig({
        target: { type: 'nope' as never },
        files: { maxSizeMB: -1, accept: ['pdf'] },
        bulk: { concurrency: 0 },
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UploadConfigError);
    const problems = (caught as UploadConfigError).problems;
    expect(problems.length).toBeGreaterThanOrEqual(4);
    expect(problems.join(' ')).toContain('target.type');
    expect(problems.join(' ')).toContain('files.accept entry "pdf"');
  });

  it('requires credentials and endpoints per target', () => {
    expect(() => parseUploadConfig({ target: { type: 'azure' } })).toThrow(/signEndpoint/);
    expect(() => parseUploadConfig({ target: { type: 'gdrive' } })).toThrow(/token/);
    expect(() => parseUploadConfig({ target: { type: 'cdn' } })).toThrow(/endpoint/);
  });

  it('caps Dropbox size at the 150 MB simple-upload limit', () => {
    expect(() => parseUploadConfig({ target: { type: 'dropbox', token: 't' }, files: { maxSizeMB: 500 } })).toThrow(/150/);
    const config = parseUploadConfig({ target: { type: 'dropbox', token: 't' } });
    expect(config.files.maxSizeMB).toBe(150);
  });
});

describe('validation', () => {
  it('matches extensions, wildcard MIME types and exact MIME types', () => {
    expect(matchesAccept(file('a.PDF', 1, 'application/pdf'), ['.pdf'])).toBe(true);
    expect(matchesAccept(file('a.png', 1, 'image/png'), ['image/*'])).toBe(true);
    expect(matchesAccept(file('a.txt', 1, 'text/plain'), ['image/*', '.pdf'])).toBe(false);
    expect(matchesAccept(file('a.csv', 1, 'text/csv'), [])).toBe(true);
  });

  it('rejects by type, min size, max size, count, total size and duplicates', () => {
    const rules = { accept: ['.pdf'], minSizeKB: 0.01, maxSizeMB: 1, maxFiles: 3, maxTotalSizeMB: 1, rejectDuplicates: true };
    const incoming = [
      file('ok.pdf', 100),
      file('bad.txt', 100),
      file('big.pdf', 2 * 1024 * 1024),
      file('ok.pdf', 100), // same name, size and date as the first -> duplicate
    ];
    const { accepted, rejected } = validateFiles(incoming, rules);
    expect(accepted.map((f) => f.name)).toEqual(['ok.pdf']);
    expect(rejected.map((r) => r.code)).toEqual(['type', 'size', 'duplicate']);
  });

  it('counts files already in the list toward maxFiles and total size', () => {
    const current = [
      { name: 'a.pdf', size: 900 * 1024, lastModified: 1 },
      { name: 'b.pdf', size: 1, lastModified: 2 },
    ];
    const { accepted, rejected } = validateFiles([file('c.pdf', 200 * 1024)], { maxTotalSizeMB: 1 }, current);
    expect(accepted).toHaveLength(0);
    expect(rejected[0].code).toBe('total-size');

    const counted = validateFiles([file('c.pdf', 1)], { maxFiles: 2 }, current);
    expect(counted.rejected[0].code).toBe('count');
  });

  it('formats byte sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5 MB');
  });
});

describe('queue', () => {
  it('never runs more than the concurrency limit at once', async () => {
    let active = 0;
    let peak = 0;
    const items = Array.from({ length: 10 }, (_, i) => i);
    await runQueue(items, 3, async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
    });
    expect(peak).toBe(3);
  });

  it('retries with doubling delays until success', async () => {
    const sleep = vi.fn(async (_ms: number) => undefined);
    let calls = 0;
    const result = await withRetries(
      async () => {
        calls++;
        if (calls < 3) throw new Error('boom');
        return 'ok';
      },
      3,
      100,
      sleep,
    );
    expect(result).toBe('ok');
    expect(calls).toBe(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([100, 200]);
  });

  it('gives up after the retry budget and never retries aborts', async () => {
    const sleep = vi.fn(async () => undefined);
    await expect(withRetries(async () => { throw new Error('x'); }, 2, 1, sleep)).rejects.toThrow('x');
    expect(sleep).toHaveBeenCalledTimes(2);

    const abort = Object.assign(new Error('cancelled'), { name: 'AbortError' });
    const sleep2 = vi.fn(async () => undefined);
    await expect(withRetries(async () => { throw abort; }, 5, 1, sleep2)).rejects.toBe(abort);
    expect(sleep2).not.toHaveBeenCalled();
  });
});

describe('adapter request builders', () => {
  it('expands {name}, {date} and {timestamp} in templates', () => {
    const now = new Date('2026-12-03T10:00:00Z');
    expect(expandTemplate('u/{date}/{name}', 'a.pdf', now)).toBe('u/2026-12-03/a.pdf');
    expect(objectKey('a.pdf', 'docs/', now)).toBe('docs/a.pdf');
    expect(objectKey('a.pdf', '', now)).toBe('a.pdf');
  });

  it('builds a multipart request for the server and adds purpose=rag for llm', () => {
    const f = file('a.pdf', 5, 'application/pdf');
    const server = buildMultipartPlan(f, { type: 'server', endpoint: '/api/upload', fieldName: 'doc' });
    expect(server.method).toBe('POST');
    expect(server.url).toBe('/api/upload');
    expect((server.body as FormData).get('doc')).toBeInstanceOf(File);

    const llm = buildMultipartPlan(f, { type: 'llm', endpoint: '/api/ingest' });
    expect((llm.body as FormData).get('purpose')).toBe('rag');
  });

  it('sets the Azure Blob block-blob header', () => {
    expect(azureBlobHeaders(file('a.png', 1, 'image/png'))).toEqual({
      'x-ms-blob-type': 'BlockBlob',
      'Content-Type': 'image/png',
    });
  });

  it('escapes non-ASCII characters in the Dropbox API argument', () => {
    const arg = dropboxApiArg(dropboxPath('résumé.pdf', '/uploads'));
    expect(arg).toContain('\\u00e9');
    expect(/[^\x00-\x7f]/.test(arg)).toBe(false);
    expect(JSON.parse(arg.replace(/\\u([0-9a-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))))).toMatchObject({
      path: '/uploads/résumé.pdf',
      mode: 'add',
    });
  });

  it('builds a Drive metadata body with an optional parent folder', () => {
    expect(JSON.parse(driveMetadata('a.pdf'))).toEqual({ name: 'a.pdf' });
    expect(JSON.parse(driveMetadata('a.pdf', 'folder123'))).toEqual({ name: 'a.pdf', parents: ['folder123'] });
  });

  it('encodes each CDN path segment and trims the base slash', () => {
    expect(cdnUrl('https://cdn.example.com/', 'my docs/a b.pdf')).toBe('https://cdn.example.com/my%20docs/a%20b.pdf');
  });
});
