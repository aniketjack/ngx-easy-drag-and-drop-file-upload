import { Component, signal } from '@angular/core';
import { EasyDndUploadComponent, UploadConfigJson } from 'easy-drag-and-drop-file-upload';

const SERVER_CONFIG: UploadConfigJson = {
  target: { type: 'server', endpoint: '/api/upload' },
  files: { accept: ['.pdf', '.png', '.jpg', '.txt'], maxSizeMB: 5, maxFiles: 10, rejectDuplicates: true },
  bulk: { concurrency: 3, retries: 2, retryDelayMs: 300 },
  ui: { title: 'Upload documents', subtitle: 'PDF, PNG, JPG, TXT · max 5 MB each' },
};

const S3_CONFIG: UploadConfigJson = {
  target: { type: 's3', signEndpoint: '/api/sign', prefix: 'uploads/{date}/' },
  files: { maxSizeMB: 20 },
  bulk: { concurrency: 2, retries: 1, retryDelayMs: 300 },
  ui: { title: 'Direct to S3 (presigned)', subtitle: 'Your backend signs the URL. The file goes straight to storage.' },
};

const DARK_GRID_CONFIG: UploadConfigJson = {
  target: { type: 'cdn', endpoint: '/cdn' },
  files: { accept: ['image/*'], maxFiles: 6 },
  ui: { title: 'CDN · dark grid', theme: 'dark', layout: 'grid', labels: { dropHere: 'Drop images here' } },
  autoUpload: false,
};

const INITIAL_EDITOR = JSON.stringify(
  {
    target: { type: 'server', endpoint: '/api/upload' },
    files: { accept: ['.pdf', '.png'], maxSizeMB: 2 },
    ui: { title: 'Live config', theme: 'light' },
  },
  null,
  2,
);

@Component({
  selector: 'demo-root',
  imports: [EasyDndUploadComponent],
  template: `
    <main>
      <h1>easy-drag-and-drop-file-upload · v2</h1>
      <p class="lead">Drag files in, or browse. Each card below uses a different JSON config.</p>

      <div class="grid">
        <section class="card" id="card-server">
          <h2>1 · App server (default) with rules</h2>
          <ngx-easy-dnd-upload [config]="serverConfig" (uploaded)="log('uploaded', $event.name)" (failed)="log('failed', $event.name + ': ' + $event.error)" (rejected)="log('rejected', $event.length + ' file(s)')" />
        </section>

        <section class="card" id="card-s3">
          <h2>2 · Amazon S3 via signing endpoint</h2>
          <ngx-easy-dnd-upload [config]="s3Config" (uploaded)="log('s3 uploaded', $event.location)" (failed)="log('s3 failed', $event.name + ': ' + $event.error)" />
        </section>

        <section class="card" id="card-cdn">
          <h2>3 · CDN, dark grid, manual upload</h2>
          <ngx-easy-dnd-upload [config]="darkConfig" (completed)="log('cdn batch done', $event.length + ' file(s)')" />
        </section>

        <section class="card" id="card-editor">
          <h2>4 · Edit the JSON config live</h2>
          <textarea [value]="draft()" (input)="draft.set($any($event.target).value)"></textarea>
          <button class="btn" type="button" (click)="applyDraft()">Apply config</button>
          @if (draftError()) {
            <div class="err">{{ draftError() }}</div>
          }
          <ngx-easy-dnd-upload [config]="liveConfig()" (uploaded)="log('live uploaded', $event.name)" />
        </section>

        <section class="card" id="demo-log-card">
          <h2>Event log</h2>
          <ol class="log">
            @for (line of events(); track $index) {
              <li>{{ line }}</li>
            }
          </ol>
        </section>
      </div>
    </main>
  `,
})
export class App {
  readonly serverConfig = SERVER_CONFIG;
  readonly s3Config = S3_CONFIG;
  readonly darkConfig = DARK_GRID_CONFIG;

  readonly draft = signal(INITIAL_EDITOR);
  readonly liveConfig = signal<UploadConfigJson>(JSON.parse(INITIAL_EDITOR));
  readonly draftError = signal<string | null>(null);
  readonly events = signal<string[]>([]);

  applyDraft(): void {
    try {
      this.liveConfig.set(JSON.parse(this.draft()));
      this.draftError.set(null);
    } catch (e) {
      this.draftError.set(`Not valid JSON: ${(e as Error).message}`);
    }
  }

  log(kind: string, detail: string): void {
    const time = new Date().toLocaleTimeString();
    this.events.update((list) => [`${time}  ${kind}: ${detail}`, ...list].slice(0, 50));
  }
}
