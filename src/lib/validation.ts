import { FileRules, RejectedFile } from './models';

const MB = 1024 * 1024;
const KB = 1024;

/** Identifies a file for duplicate checks. */
export interface FileKey {
  name: string;
  size: number;
  lastModified: number;
}

export function fileKey(file: FileKey): string {
  return `${file.name}|${file.size}|${file.lastModified}`;
}

/**
 * True if the file matches one accept entry.
 * Entries are extensions (".pdf") or MIME types ("image/png", "image/*").
 */
export function matchesAccept(file: Pick<File, 'name' | 'type'>, accept: string[]): boolean {
  if (accept.length === 0) return true;
  const name = file.name.toLowerCase();
  const type = (file.type || '').toLowerCase();
  return accept.some((rule) => {
    const r = rule.toLowerCase();
    if (r.startsWith('.')) return name.endsWith(r);
    if (r.endsWith('/*')) return type.startsWith(r.slice(0, -1));
    return type === r;
  });
}

export interface ValidationResult {
  accepted: File[];
  rejected: RejectedFile[];
}

/**
 * Checks incoming files against the rules.
 * `current` describes files already in the list, so count, total size and duplicates include them.
 */
export function validateFiles(
  incoming: File[],
  rules: FileRules,
  current: FileKey[] = [],
): ValidationResult {
  const accepted: File[] = [];
  const rejected: RejectedFile[] = [];
  const seen = new Set(current.map(fileKey));
  let count = current.length;
  let totalBytes = current.reduce((sum, f) => sum + f.size, 0);

  for (const file of incoming) {
    const reject = (code: RejectedFile['code'], reason: string) =>
      rejected.push({ file, code, reason });

    if (rules.accept && !matchesAccept(file, rules.accept)) {
      reject('type', `"${file.name}" is not an allowed type`);
      continue;
    }
    if (rules.minSizeKB !== undefined && file.size < rules.minSizeKB * KB) {
      reject('min-size', `"${file.name}" is smaller than ${rules.minSizeKB} KB`);
      continue;
    }
    if (rules.maxSizeMB !== undefined && file.size > rules.maxSizeMB * MB) {
      reject('size', `"${file.name}" is larger than ${rules.maxSizeMB} MB`);
      continue;
    }
    if (rules.maxFiles !== undefined && count + 1 > rules.maxFiles) {
      reject('count', `You can add at most ${rules.maxFiles} file(s)`);
      continue;
    }
    if (rules.maxTotalSizeMB !== undefined && totalBytes + file.size > rules.maxTotalSizeMB * MB) {
      reject('total-size', `Total size would exceed ${rules.maxTotalSizeMB} MB`);
      continue;
    }
    const key = fileKey(file);
    if (rules.rejectDuplicates && seen.has(key)) {
      reject('duplicate', `"${file.name}" is already in the list`);
      continue;
    }

    seen.add(key);
    count += 1;
    totalBytes += file.size;
    accepted.push(file);
  }

  return { accepted, rejected };
}

/** Human-readable size, for example 1.5 MB. */
export function formatBytes(bytes: number, decimals = 1): string {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${parseFloat((bytes / Math.pow(1024, i)).toFixed(decimals))} ${units[i]}`;
}
