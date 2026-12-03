// Additions to the File System Access API that are still missing from lib.dom (Chromium only).
type FsPermissionMode = 'read' | 'readwrite';

interface FileSystemHandle {
  queryPermission(descriptor?: { mode?: FsPermissionMode }): Promise<PermissionState>;
  requestPermission(descriptor?: { mode?: FsPermissionMode }): Promise<PermissionState>;
}

interface FileSystemDirectoryHandle {
  entries(): AsyncIterableIterator<[string, FileSystemFileHandle | FileSystemDirectoryHandle]>;
}

interface Window {
  /** Asks where to save a file and returns it, to write it directly (the exit archive, #92) */
  showSaveFilePicker?(options?: { id?: string; suggestedName?: string; types?: { description?: string; accept: Record<string, string[]> }[] }): Promise<FileSystemFileHandle>;
  showDirectoryPicker?(options?: {
    id?: string;
    mode?: FsPermissionMode;
    startIn?: 'desktop' | 'documents' | 'downloads' | FileSystemHandle;
  }): Promise<FileSystemDirectoryHandle>;
}
