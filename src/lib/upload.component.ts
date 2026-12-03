import { ChangeDetectionStrategy, Component, computed, input, OnDestroy, output, signal } from '@angular/core';
import { createAdapter, StorageAdapter } from './adapters';
import { parseUploadConfig, UploadConfigError } from './config';
import { filesFromDrop } from './drop';
import { RejectedFile, UploadConfig, UploadConfigJson, UploadedFile, UploadFailure } from './models';
import { isAbort, runQueue, withRetries } from './queue';
import { FileKey, formatBytes, validateFiles } from './validation';

export type ItemStatus = 'queued' | 'uploading' | 'done' | 'error' | 'cancelled';

export interface UploadItem {
  id: string;
  file: File;
  status: ItemStatus;
  progress: number;
  attempts: number;
  error?: string;
  result?: UploadedFile;
  controller?: AbortController;
}

@Component({
  selector: 'ngx-easy-dnd-upload',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './upload.component.css',
  template: `
    <section class="edu" [class.dark]="config().ui.theme === 'dark'" [attr.data-layout]="config().ui.layout">
      <header class="edu-head">
        <h4>{{ config().ui.title }}</h4>
        @if (config().ui.subtitle) {
          <p class="edu-sub">{{ config().ui.subtitle }}</p>
        }
      </header>

      @if (configError(); as problems) {
        <div class="edu-config-error" role="alert">
          <strong>Invalid upload config. Using defaults.</strong>
          <ul>
            @for (problem of problems; track $index) {
              <li>{{ problem }}</li>
            }
          </ul>
        </div>
      }

      <div
        class="edu-drop"
        [class.over]="dragOver()"
        (dragover)="onDragOver($event)"
        (dragleave)="dragOver.set(false)"
        (drop)="onDrop($event)"
        role="button"
        tabindex="0"
        (keydown.enter)="fileInput.click()"
      >
        <input
          #fileInput
          type="file"
          class="edu-input"
          [attr.accept]="acceptAttr()"
          [multiple]="config().files.maxFiles !== 1"
          (change)="onBrowse($event)"
        />
        <p class="edu-drop-text">{{ labels().dropHere }}</p>
        <p class="edu-or">{{ labels().or }}</p>
        <span class="edu-btn">{{ labels().browse }}</span>
      </div>

      @if (rejected().length > 0) {
        <ul class="edu-rejected" role="alert">
          @for (r of rejected(); track $index) {
            <li>{{ labels().rejected }}: {{ r.reason }}</li>
          }
        </ul>
      }

      @if (items().length > 0) {
        <div class="edu-summary">{{ summary() }}</div>
        <ul class="edu-list">
          @for (item of items(); track item.id) {
            <li class="edu-item" [attr.data-status]="item.status">
              <div class="edu-meta">
                <span class="edu-name">{{ item.file.name }}</span>
                <span class="edu-size">{{ formatSize(item.file.size) }}</span>
                <span class="edu-state">{{ statusLabel(item) }}</span>
              </div>
              @if (config().ui.showProgress && (item.status === 'uploading' || item.status === 'done')) {
                <div class="edu-bar"><div class="edu-fill" [style.width.%]="item.progress * 100"></div></div>
              }
              @if (item.error) {
                <div class="edu-error">{{ item.error }}</div>
              }
              <div class="edu-actions">
                @if (item.status === 'uploading' || item.status === 'queued') {
                  <button type="button" (click)="cancel(item.id)">{{ labels().cancel }}</button>
                }
                @if (item.status === 'error' || item.status === 'cancelled') {
                  <button type="button" (click)="retry(item.id)">{{ labels().retry }}</button>
                }
                @if (item.status !== 'uploading') {
                  <button type="button" (click)="remove(item.id)">{{ labels().remove }}</button>
                }
              </div>
            </li>
          }
        </ul>
      }

      @if (!config().autoUpload && hasQueued()) {
        <button type="button" class="edu-upload" (click)="startUploads()" [disabled]="busy()">
          {{ labels().upload }}
        </button>
      }
    </section>
  `,
})
export class EasyDndUploadComponent implements OnDestroy {
  /* ---- Inputs ----------------------------------------------------------
   * Full JSON config goes in `config`. The four legacy inputs from v1 still work.
   */
  readonly config_ = input<UploadConfigJson | null>(null, { alias: 'config' });
  readonly title = input<string>();
  readonly allowedFiles = input<string>();
  readonly fileLimit = input<number>();
  readonly allowMultiple = input<boolean>();

  /* ---- Outputs ---------------------------------------------------------- */
  /** v1 compatibility: the current list of accepted File objects. */
  readonly droppedFiles = output<File[]>();
  /** Fires for each file that finishes uploading. */
  readonly uploaded = output<UploadedFile>();
  /** Fires for each file that fails after all retries. */
  readonly failed = output<UploadFailure>();
  /** Files that were refused by the rules, with the reason. */
  readonly rejected_ = output<RejectedFile[]>({ alias: 'rejected' });
  /** Fires when every queued file has settled. */
  readonly completed = output<UploadedFile[]>();

  /* ---- State ------------------------------------------------------------ */
  readonly items = signal<UploadItem[]>([]);
  readonly rejected = signal<RejectedFile[]>([]);
  readonly dragOver = signal(false);
  readonly busy = signal(false);

  /** Problems found in the config, or null when it is valid. Shown in the UI. */
  readonly configError = computed<string[] | null>(() => {
    try {
      this.resolvedConfig();
      return null;
    } catch (error) {
      return error instanceof UploadConfigError ? error.problems : [String(error)];
    }
  });

  /** The effective config. Falls back to defaults while the config is invalid. */
  readonly config = computed<UploadConfig>(() => {
    try {
      return this.resolvedConfig();
    } catch {
      return parseUploadConfig({});
    }
  });

  readonly labels = computed(() => this.config().ui.labels);
  readonly acceptAttr = computed(() => this.config().files.accept?.join(',') ?? null);
  readonly hasQueued = computed(() => this.items().some((i) => i.status === 'queued'));
  readonly summary = computed(() => {
    const items = this.items();
    const total = items.reduce((sum, i) => sum + i.file.size, 0);
    return this.labels().summary.replace('{count}', String(items.length)).replace('{size}', formatBytes(total));
  });

  private adapter: StorageAdapter | null = null;
  private adapterKey = '';

  /** Merges the JSON config with the v1 inputs. Throws UploadConfigError if invalid. */
  private resolvedConfig(): UploadConfig {
    const legacy: UploadConfigJson = {};
    const title = this.title();
    if (title !== undefined) legacy.ui = { title };
    const allowed = this.allowedFiles();
    const limit = this.fileLimit();
    const multiple = this.allowMultiple();
    legacy.files = {
      ...(allowed !== undefined && allowed !== '*' ? { accept: allowed.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
      ...(limit !== undefined && limit > 0 ? { maxFiles: limit } : {}),
      ...(multiple === false ? { maxFiles: 1 } : {}),
    };
    const json = this.config_() ?? {};
    return parseUploadConfig({
      ...json,
      ui: { ...(json.ui ?? {}), ...(legacy.ui ?? {}) },
      files: { ...(json.files ?? {}), ...legacy.files },
    });
  }

  ngOnDestroy(): void {
    this.cancelAll();
  }

  /* ---- Public API -------------------------------------------------------- */

  /** Adds files programmatically, for example from your own file picker. */
  addFiles(files: File[]): void {
    const current: FileKey[] = this.items().map((i) => ({ name: i.file.name, size: i.file.size, lastModified: i.file.lastModified }));
    const { accepted, rejected } = validateFiles(files, this.config().files, current);

    this.rejected.set(rejected);
    if (rejected.length > 0) this.rejected_.emit(rejected);
    if (accepted.length === 0) return;

    const newItems: UploadItem[] = accepted.map((file) => ({
      id: newId(),
      file,
      status: 'queued',
      progress: 0,
      attempts: 0,
    }));
    this.items.update((list) => [...list, ...newItems]);
    this.droppedFiles.emit(this.items().map((i) => i.file));

    if (this.config().autoUpload) void this.startUploads();
  }

  /** Uploads every queued file, respecting the concurrency and retry settings. */
  async startUploads(): Promise<void> {
    if (this.busy()) return;
    const { bulk } = this.config();
    const adapter = this.getAdapter();
    const queued = () => this.items().filter((i) => i.status === 'queued');

    this.busy.set(true);
    try {
      // Loop until nothing is queued, so files added or retried during a batch also upload.
      let batch = queued();
      while (batch.length > 0) {
        await runQueue(batch, bulk.concurrency, (item) => this.uploadItem(item, adapter));
        batch = queued();
      }
    } finally {
      this.busy.set(false);
    }

    const settled = this.items().filter((i) => i.status === 'done').map((i) => i.result!);
    this.completed.emit(settled);
  }

  cancel(id: string): void {
    const item = this.find(id);
    if (!item) return;
    if (item.status === 'uploading' || item.status === 'queued') {
      item.controller?.abort();
      this.patch(id, { status: 'cancelled' });
    }
  }

  retry(id: string): void {
    this.patch(id, { status: 'queued', error: undefined, progress: 0 });
    void this.startUploads();
  }

  remove(id: string): void {
    const item = this.find(id);
    if (!item || item.status === 'uploading') return;
    this.items.update((list) => list.filter((i) => i.id !== id));
    this.droppedFiles.emit(this.items().map((i) => i.file));
  }

  /* ---- Event handlers ---------------------------------------------------- */

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    this.dragOver.set(true);
  }

  async onDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.dragOver.set(false);
    const files = await filesFromDrop(event.dataTransfer);
    if (files.length > 0) this.addFiles(files);
  }

  onBrowse(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = ''; // allow choosing the same file again
    if (files.length > 0) this.addFiles(files);
  }

  /* ---- Helpers ----------------------------------------------------------- */

  formatSize(bytes: number): string {
    return formatBytes(bytes);
  }

  statusLabel(item: UploadItem): string {
    const l = this.labels();
    switch (item.status) {
      case 'queued': return l.queued;
      case 'uploading': {
        const retry = item.attempts > 1 ? ` · ${l.retry.toLowerCase()} ${item.attempts - 1}` : '';
        return `${l.uploading} ${Math.round(item.progress * 100)}%${retry}`;
      }
      case 'done': return l.done;
      case 'error': return l.failed;
      case 'cancelled': return l.cancelled;
    }
  }

  private async uploadItem(item: UploadItem, adapter: StorageAdapter): Promise<void> {
    // The batch was chosen earlier, so re-check: the item may have been cancelled or removed since.
    if (this.find(item.id)?.status !== 'queued') return;
    const controller = new AbortController();
    this.patch(item.id, { status: 'uploading', progress: 0, controller });
    const { retries, retryDelayMs } = this.config().bulk;

    try {
      const result = await withRetries(
        async (n) => {
          this.patch(item.id, { attempts: n + 1, progress: 0 });
          return adapter.upload(item.file, {
            signal: controller.signal,
            onProgress: (fraction) => this.patch(item.id, { progress: fraction }),
          });
        },
        retries,
        retryDelayMs,
      );
      this.patch(item.id, { status: 'done', progress: 1, result, controller: undefined });
      this.uploaded.emit(result);
    } catch (error) {
      if (isAbort(error) || controller.signal.aborted) {
        this.patch(item.id, { status: 'cancelled', controller: undefined });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.patch(item.id, { status: 'error', error: message, controller: undefined });
      this.failed.emit({ name: item.file.name, error: message });
    }
  }

  private getAdapter(): StorageAdapter {
    const config = this.config();
    const key = JSON.stringify(config.target, (_, v) => (typeof v === 'function' ? 'fn' : v));
    if (!this.adapter || key !== this.adapterKey) {
      this.adapter = createAdapter(config.target);
      this.adapterKey = key;
    }
    return this.adapter;
  }

  private cancelAll(): void {
    for (const item of this.items()) item.controller?.abort();
  }

  private find(id: string): UploadItem | undefined {
    return this.items().find((i) => i.id === id);
  }

  private patch(id: string, changes: Partial<UploadItem>): void {
    this.items.update((list) => list.map((i) => (i.id === id ? { ...i, ...changes } : i)));
  }
}

function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
