# Changelog

## 2.0.0

Rewrite. Requires Angular 22 or later.

### Added
- JSON configuration (`UploadConfigJson`) with `parseUploadConfig` validation. It lists every problem at once.
- Storage targets: `server`, `s3`, `azure`, `cdn`, `gdrive`, `dropbox`, `llm`. Each target is an adapter with its own request builder.
- Bulk upload: concurrency limit, retries with exponential backoff, per-file cancel and retry, and folder drop.
- Validation by extension or MIME type, min and max file size, file count, total size, and duplicates.
- Real upload progress through XMLHttpRequest.
- Light and dark themes, list and grid layouts, CSS variables, and replaceable labels.
- Outputs: `uploaded`, `failed`, `completed`, `rejected`.

### Changed
- The component is standalone. The v1 inputs (`title`, `allowedFiles`, `fileLimit`, `allowMultiple`) and the `droppedFiles` output still work.
- The v1 progress simulator is gone. Uploads now use the configured target.

### Removed
- The Angular 12 `EasyDragAndDropFileUploadModule`. Import `EasyDndUploadComponent` directly.

## 1.0.3

- Last v1 release: dropzone UI, file list, and simulated progress.
