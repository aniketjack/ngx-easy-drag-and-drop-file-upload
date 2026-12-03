# easy-drag-and-drop-file-upload

An Angular drag-and-drop file upload component. Configure it with JSON, and send files to your app server, Amazon S3, Azure Blob Storage, a CDN, Google Drive, Dropbox, or an LLM ingestion endpoint.

> **v2.0** is a rewrite. The v1 API still works (see [Migrating from v1](#migrating-from-v1)).

## See it working

The demo app runs four configurations side by side: app server with validation rules, direct-to-S3 through a signing endpoint, a dark CDN grid with manual upload, and a live JSON editor.

![Animated demo: rejected file, upload, and automatic retry](docs/demo.gif)

*The server card: `notes.exe` is refused by the type rule, `flaky-invoice.pdf` fails once and retries, and the other files upload.*

| Full demo page | Dark grid, manual upload |
| --- | --- |
| ![Full demo page](docs/screenshot-full.png) | ![Dark grid with manual upload](docs/screenshot-dark-grid.png) |

| Rules and progress | Invalid config shows every problem |
| --- | --- |
| ![App server card with rules and progress](docs/screenshot-server.png) | ![Config error panel](docs/screenshot-config-error.png) |

Run it yourself:

```bash
npm install
npm run demo:build   # builds the demo app
npm run demo:start   # http://localhost:4300 (mock upload backend included)
```

## Features

- **Drag and drop** single files, multiple files, or whole folders
- **Bulk upload** with a concurrency limit, retries with exponential backoff, and per-file cancel and retry
- **Validation** by extension or MIME type, min and max file size, file count, total size, and duplicates
- **Storage targets** chosen in JSON: `server` (default), `s3`, `azure`, `cdn`, `gdrive`, `dropbox`, `llm`
- **Progress** per file, through XMLHttpRequest upload events
- **Themable** with CSS variables, with light and dark themes and list or grid layouts
- **Localizable**: every label can be replaced through `ui.labels`
- **No cloud secrets in the browser** for S3 and Azure: your backend signs the URL

## Install

```bash
npm i easy-drag-and-drop-file-upload
```

Requires Angular 22 or later. The component is standalone, so import it directly:

```ts
import { Component } from '@angular/core';
import { EasyDndUploadComponent, UploadConfigJson, UploadedFile } from 'easy-drag-and-drop-file-upload';

@Component({
  selector: 'app-root',
  imports: [EasyDndUploadComponent],
  template: `
    <ngx-easy-dnd-upload [config]="config" (uploaded)="onUploaded($event)" (failed)="onFailed($event)" />
  `,
})
export class AppComponent {
  config: UploadConfigJson = {
    target: { type: 'server', endpoint: '/api/upload' },
    files: { accept: ['.pdf', '.docx', 'image/*'], maxSizeMB: 25, maxFiles: 20 },
    bulk: { concurrency: 4, retries: 3 },
    ui: { title: 'Upload your documents' },
  };

  onUploaded(file: UploadedFile) {
    console.log('Stored at', file.location);
  }

  onFailed(e: { name: string; error: string }) {
    console.error(`${e.name} failed: ${e.error}`);
  }
}
```

## JSON configuration

Every section is optional. Missing values use the defaults shown.

```json
{
  "target": {
    "type": "s3",
    "signEndpoint": "/api/uploads/sign",
    "prefix": "uploads/{date}/"
  },
  "files": {
    "accept": [".pdf", ".png", "image/*"],
    "minSizeKB": 1,
    "maxSizeMB": 50,
    "maxTotalSizeMB": 500,
    "maxFiles": 25,
    "rejectDuplicates": true
  },
  "bulk": { "concurrency": 3, "retries": 2, "retryDelayMs": 500 },
  "ui": {
    "title": "Upload files",
    "subtitle": "PDF and images, up to 50 MB each",
    "theme": "light",
    "layout": "list",
    "showProgress": true,
    "labels": { "browse": "Choose files", "upload": "Start upload" }
  },
  "autoUpload": true
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `target.type` | `server` | Where files go. See [Storage targets](#storage-targets). |
| `target.endpoint` | `/api/upload` for `server` | URL for `server`, `llm`, or `cdn`. |
| `target.signEndpoint` | — | Your backend URL that returns a signed upload URL (`s3`, `azure`). |
| `target.fieldName` | `file` | Multipart field name for `server` and `llm`. |
| `target.prefix` | — | Folder or key prefix. `{name}`, `{date}`, and `{timestamp}` are expanded. |
| `target.headers` | — | Extra request headers. |
| `target.token` | — | OAuth token or a function that returns one (`gdrive`, `dropbox`). |
| `target.folderId` | — | Google Drive parent folder id (`gdrive`). |
| `target.dropboxFolder` | — | Dropbox folder path, for example `/uploads` (`dropbox`). |
| `files.accept` | any | Extensions (`.pdf`) or MIME types (`image/*`, `application/pdf`). |
| `files.maxSizeMB` / `minSizeKB` | — | Per-file size limits. |
| `files.maxTotalSizeMB` | — | Limit on combined size of all files in the list. |
| `files.maxFiles` | — | Limit on the number of files in the list. |
| `files.rejectDuplicates` | `false` | Reject a file with the same name, size, and last-modified time as one in the list. |
| `bulk.concurrency` | `3` | Files uploaded at once (1 to 10). |
| `bulk.retries` | `2` | Retries per file after a failure. |
| `bulk.retryDelayMs` | `500` | First retry delay. Each retry doubles it. |
| `ui.theme` | `light` | `light` or `dark`. |
| `ui.layout` | `list` | `list` or `grid`. |
| `ui.showProgress` | `true` | Show progress bars. |
| `ui.labels` | English | Replace any label, for localization. |
| `autoUpload` | `true` | Start uploading when files are added. If `false`, the user clicks **Upload**. |

Invalid configs throw `UploadConfigError` with every problem listed. Validate in your own code with `parseUploadConfig(json)`.

## Storage targets

| `target.type` | Sends files to | You provide |
| --- | --- | --- |
| `server` (default) | `POST` multipart to `endpoint` | An endpoint that accepts multipart. Return JSON `{ "url": "..." }` to set the stored location. |
| `s3` | Presigned `PUT` to S3 | `signEndpoint` that returns `{ "uploadUrl": "...", "headers": {...} }`. |
| `azure` | `PUT` to a SAS URL with `x-ms-blob-type: BlockBlob` | `signEndpoint` that returns `{ "uploadUrl": "..." }`. |
| `cdn` | `PUT` to `endpoint/{prefix}{name}` | A CDN or origin that accepts `PUT`. |
| `gdrive` | Resumable upload to Google Drive | An OAuth access token (`target.token`). |
| `dropbox` | Simple upload to Dropbox (150 MB max) | An OAuth access token (`target.token`). |
| `llm` | `POST` multipart with `purpose=rag` | An ingestion endpoint. Your backend can chunk, embed, and index the file there. |

### Signing endpoint (S3 and Azure)

The browser sends this request:

```http
POST /api/uploads/sign
Content-Type: application/json

{ "name": "report.pdf", "key": "uploads/2026-12-03/report.pdf", "size": 52311, "type": "application/pdf" }
```

Your backend creates the presigned or SAS URL and returns it:

```json
{ "uploadUrl": "https://bucket.s3.amazonaws.com/uploads/2026-12-03/report.pdf?X-Amz-...", "headers": { "Content-Type": "application/pdf" } }
```

Keep cloud keys on the server. Limit the URL's lifetime and allowed content type.

### OAuth tokens (Google Drive and Dropbox)

`target.token` can be a function, so you can refresh the token on each upload:

```ts
target: { type: 'gdrive', token: () => this.auth.getDriveAccessToken() }
```

Tokens are visible to anyone who uses the page. Use short-lived tokens, and issue them from your backend with the smallest scope that works.

## Events

| Output | Payload | When |
| --- | --- | --- |
| `uploaded` | `UploadedFile` | A file finished uploading. |
| `failed` | `{ name, error }` | A file failed after all retries. |
| `completed` | `UploadedFile[]` | The batch finished. |
| `rejected` | `RejectedFile[]` | Files were refused by the rules, with the reason. |
| `droppedFiles` | `File[]` | The list changed (v1 compatible). |

## Programmatic use

```ts
import { parseUploadConfig, validateFiles, createAdapter } from 'easy-drag-and-drop-file-upload';

const config = parseUploadConfig(json);
const { accepted, rejected } = validateFiles(files, config.files);
const adapter = createAdapter(config.target);
const result = await adapter.upload(accepted[0], { onProgress: (p) => console.log(p) });
```

## Theming

Override the CSS variables on the component or a parent element:

```css
ngx-easy-dnd-upload {
  --edu-accent: #0b5cad;
  --edu-radius: 4px;
  --edu-progress: #22c55e;
}
```

## Migrating from v1

v1 inputs still work:

| v1 input | v2 equivalent |
| --- | --- |
| `title` | `ui.title` |
| `allowedFiles` (`".xls,.csv"`) | `files.accept` |
| `fileLimit` | `files.maxFiles` |
| `allowMultiple` | `files.maxFiles: 1` when `false` |

v1 emitted `droppedFiles` with the file list. v2 still does. v1 simulated progress. v2 uploads for real, so you need a `target`. The default `server` target posts to `/api/upload`. If you only want the file list and no upload, set `autoUpload: false` and handle `droppedFiles` yourself.

## Not in v2.0 yet

These were in the roadmap and are not implemented:

- Hash-based duplicate detection (duplicates are matched on name, size, and last-modified time)
- Malware scan hook
- Image compression, cropping, and thumbnails
- Chunked resumable uploads for `s3`, `azure`, and `cdn`
- A JSON Schema file for editor autocomplete
- Theme presets beyond light and dark

## Testing

| Suite | What it covers | Command |
| --- | --- | --- |
| Unit (18 tests, Vitest) | Config parsing and errors, accept rules, size and count limits, duplicates, queue concurrency, retry backoff, request builders | `npm test` |
| End-to-end (22 checks, Chrome) | Browse and drop, rejections, duplicates, retry, server, signed S3 upload, CDN, cancel and retry, dark grid, live config editor, invalid config, console errors | `npm run demo:start` in one terminal, then `npm run e2e` in another |

The end-to-end suite also creates the screenshots and `docs/demo.gif`. It needs `ffmpeg` on the PATH. Restart the demo server before each run, because the mock server fails each "flaky" file once.

## Development

```bash
npm install
npm test          # unit tests (Vitest)
npm run typecheck # strict TypeScript
npm run build     # builds dist/ with ng-packagr
npm run demo:build
npm run demo:start
npm run e2e       # browser tests against the running demo
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues as described in [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
