/**
 * Collects every file from a drop, including files inside dropped folders.
 * Falls back to dataTransfer.files where the Entries API is unavailable.
 */
export async function filesFromDrop(dataTransfer: DataTransfer | null): Promise<File[]> {
  if (!dataTransfer) return [];
  const entries = Array.from(dataTransfer.items ?? [])
    .map((item) => item.webkitGetAsEntry?.() ?? null)
    .filter((entry): entry is FileSystemEntry => entry !== null);

  if (entries.length === 0) return Array.from(dataTransfer.files ?? []);

  const nested = await Promise.all(entries.map(walkEntry));
  return ([] as File[]).concat(...nested);
}

/** Recursively reads a file or folder entry. */
export async function walkEntry(entry: FileSystemEntry): Promise<File[]> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) =>
      (entry as FileSystemFileEntry).file(resolve, reject),
    );
    return [file];
  }
  if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const children: FileSystemEntry[] = [];
    // readEntries returns results in batches; keep reading until it returns an empty batch.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (batch.length === 0) break;
      children.push(...batch);
    }
    const nested = await Promise.all(children.map(walkEntry));
    return ([] as File[]).concat(...nested);
  }
  return [];
}
