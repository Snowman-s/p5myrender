
/** Chromium 系だけにある File System Access API(lib.dom に含まれない) */
interface FilePickerOptions {
  types?: { description?: string; accept: Record<string, string[]> }[];
}
interface Window {
  showSaveFilePicker?(options?: FilePickerOptions & { suggestedName?: string }): Promise<FileSystemFileHandle>;
  showOpenFilePicker?(options?: FilePickerOptions): Promise<FileSystemFileHandle[]>;
}
