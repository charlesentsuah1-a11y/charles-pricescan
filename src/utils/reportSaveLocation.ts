export type ReportSaveMode = 'default' | 'prompt' | 'folder' | 'share';

export interface SaveReportResult {
  saved: boolean;
  cancelled?: boolean;
  modeUsed: ReportSaveMode;
  locationLabel: string;
  message?: string;
}

export interface ReportSaveCapabilities {
  saveFilePicker: boolean;
  directoryPicker: boolean;
  fileShare: boolean;
}

interface StoredFilePermissionDescriptor {
  mode?: 'read' | 'readwrite';
}

interface WritableLike {
  write: (data: Blob) => Promise<void>;
  close: () => Promise<void>;
}

interface FileHandleLike {
  createWritable: () => Promise<WritableLike>;
}

interface DirectoryHandleLike {
  name?: string;
  queryPermission?: (descriptor?: StoredFilePermissionDescriptor) => Promise<PermissionState>;
  requestPermission?: (descriptor?: StoredFilePermissionDescriptor) => Promise<PermissionState>;
  getFileHandle: (name: string, options?: {create?: boolean}) => Promise<FileHandleLike>;
}

type FilePickerWindow = Window & {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{
      description?: string;
      accept: Record<string, string[]>;
    }>;
  }) => Promise<FileHandleLike>;
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
  }) => Promise<DirectoryHandleLike>;
};

const SAVE_MODE_STORAGE_KEY = 'demaadi_report_save_mode_v1';
const SAVE_FOLDER_NAME_STORAGE_KEY = 'demaadi_report_save_folder_name_v1';
const HANDLE_DB_NAME = 'demaadi-report-preferences';
const HANDLE_STORE_NAME = 'handles';
const HANDLE_RECORD_KEY = 'report-directory';

export function getReportSaveCapabilities(): ReportSaveCapabilities {
  if (typeof window === 'undefined') {
    return {saveFilePicker: false, directoryPicker: false, fileShare: false};
  }
  const win = window as FilePickerWindow;
  const saveFilePicker = typeof win.showSaveFilePicker === 'function';
  const directoryPicker = typeof win.showDirectoryPicker === 'function';
  let fileShare = false;
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      if (typeof navigator.canShare === 'function' && typeof File === 'function') {
        const probe = new File(['ok'], 'report.csv', {type: 'text/csv'});
        fileShare = navigator.canShare({files: [probe]});
      }
    } catch {
      fileShare = false;
    }
  }
  return {saveFilePicker, directoryPicker, fileShare};
}

export function loadReportSaveMode(): ReportSaveMode {
  try {
    const raw = window.localStorage?.getItem(SAVE_MODE_STORAGE_KEY);
    if (raw === 'default' || raw === 'prompt' || raw === 'folder' || raw === 'share') {
      return raw;
    }
  } catch {
    // Ignore storage errors
  }
  const caps = getReportSaveCapabilities();
  if (caps.saveFilePicker) return 'prompt';
  return 'default';
}

export function saveReportSaveMode(mode: ReportSaveMode): void {
  try {
    window.localStorage?.setItem(SAVE_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
}

export function loadSavedReportFolderName(): string {
  try {
    return window.localStorage?.getItem(SAVE_FOLDER_NAME_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function setSavedReportFolderName(name: string): void {
  try {
    if (name) {
      window.localStorage?.setItem(SAVE_FOLDER_NAME_STORAGE_KEY, name);
    } else {
      window.localStorage?.removeItem(SAVE_FOLDER_NAME_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(HANDLE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(HANDLE_STORE_NAME)) {
        db.createObjectStore(HANDLE_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Unable to open folder storage.'));
  });
}

async function storeDirectoryHandle(handle: DirectoryHandleLike): Promise<void> {
  const db = await openHandleDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE_NAME, 'readwrite');
      tx.objectStore(HANDLE_STORE_NAME).put(handle, HANDLE_RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Unable to save folder reference.'));
    });
  } finally {
    db.close();
  }
}

async function readDirectoryHandle(): Promise<DirectoryHandleLike | null> {
  if (typeof window === 'undefined' || !window.indexedDB) return null;
  try {
    const db = await openHandleDb();
    try {
      return await new Promise<DirectoryHandleLike | null>((resolve, reject) => {
        const tx = db.transaction(HANDLE_STORE_NAME, 'readonly');
        const req = tx.objectStore(HANDLE_STORE_NAME).get(HANDLE_RECORD_KEY);
        req.onsuccess = () => resolve((req.result as DirectoryHandleLike | undefined) ?? null);
        req.onerror = () => reject(req.error || new Error('Unable to read saved folder.'));
      });
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function clearSavedReportFolder(): Promise<void> {
  setSavedReportFolderName('');
  if (typeof window === 'undefined' || !window.indexedDB) return;
  try {
    const db = await openHandleDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(HANDLE_STORE_NAME, 'readwrite');
        tx.objectStore(HANDLE_STORE_NAME).delete(HANDLE_RECORD_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Unable to clear saved folder.'));
      });
    } finally {
      db.close();
    }
  } catch {
    // Ignore storage cleanup errors
  }
}

export async function pickReportFolder(): Promise<{
  ok: boolean;
  name?: string;
  cancelled?: boolean;
  message?: string;
}> {
  const win = typeof window !== 'undefined' ? (window as FilePickerWindow) : null;
  if (!win?.showDirectoryPicker) {
    return {
      ok: false,
      message: 'This browser does not support choosing a default folder. Use "Ask where to save" or browser Downloads instead.',
    };
  }
  try {
    const handle = await win.showDirectoryPicker({
      id: 'demaadi-reports',
      mode: 'readwrite',
    });
    const folderName = handle?.name || 'Selected folder';
    await storeDirectoryHandle(handle);
    setSavedReportFolderName(folderName);
    saveReportSaveMode('folder');
    return {
      ok: true,
      name: folderName,
      message: `Reports will now save to "${folderName}".`,
    };
  } catch (err) {
    const name = err instanceof DOMException ? err.name : (err as {name?: string})?.name;
    if (name === 'AbortError') {
      return {ok: false, cancelled: true};
    }
    if (name === 'SecurityError') {
      return {
        ok: false,
        message: 'Folder selection is blocked inside this embedded preview. Open the app in a full browser tab to choose a folder.',
      };
    }
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Unable to select a folder on this device.',
    };
  }
}

function getFilePickerTypes(filename: string, mimeType: string) {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.pdf')) {
    return [{description: 'PDF Document', accept: {'application/pdf': ['.pdf']}}];
  }
  if (lower.endsWith('.xlsx')) {
    return [
      {
        description: 'Excel Workbook',
        accept: {
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
        },
      },
    ];
  }
  if (lower.endsWith('.xls')) {
    return [{description: 'Excel Spreadsheet', accept: {'application/vnd.ms-excel': ['.xls']}}];
  }
  if (lower.endsWith('.ods')) {
    return [
      {
        description: 'OpenDocument Spreadsheet',
        accept: {'application/vnd.oasis.opendocument.spreadsheet': ['.ods']},
      },
    ];
  }
  if (lower.endsWith('.csv')) {
    return [{description: 'CSV File', accept: {'text/csv': ['.csv']}}];
  }
  if (mimeType) {
    return [{description: 'Report File', accept: {[mimeType]: []}}];
  }
  return undefined;
}

function triggerLegacyDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sanitizeFilename(raw: string): string {
  return raw.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').trim() || 'report';
}

async function ensureFolderWritePermission(handle: DirectoryHandleLike): Promise<boolean> {
  if (typeof handle.queryPermission === 'function') {
    const status = await handle.queryPermission({mode: 'readwrite'});
    if (status === 'granted') return true;
  }
  if (typeof handle.requestPermission === 'function') {
    const status = await handle.requestPermission({mode: 'readwrite'});
    return status === 'granted';
  }
  return true;
}

export async function saveReportBlob(
  blob: Blob,
  filename: string,
  overrideMode?: ReportSaveMode,
): Promise<SaveReportResult> {
  const safeName = sanitizeFilename(filename);
  const mode = overrideMode ?? loadReportSaveMode();
  const win = typeof window !== 'undefined' ? (window as FilePickerWindow) : null;

  if (mode === 'folder') {
    try {
      const handle = await readDirectoryHandle();
      if (handle) {
        const granted = await ensureFolderWritePermission(handle);
        if (granted) {
          const fileHandle = await handle.getFileHandle(safeName, {create: true});
          const writable = await fileHandle.createWritable();
          await writable.write(blob);
          await writable.close();
          const folderName = handle.name || loadSavedReportFolderName() || 'Selected folder';
          return {
            saved: true,
            modeUsed: 'folder',
            locationLabel: folderName,
            message: `Saved "${safeName}" to folder "${folderName}".`,
          };
        }
      }
      // If no folder saved yet or permission not granted, prompt picker if available
      if (win?.showDirectoryPicker) {
        const picked = await pickReportFolder();
        if (picked.cancelled) {
          return {
            saved: false,
            cancelled: true,
            modeUsed: 'folder',
            locationLabel: 'Cancelled',
            message: 'Report save cancelled.',
          };
        }
        if (picked.ok) {
          const fresh = await readDirectoryHandle();
          if (fresh) {
            const fileHandle = await fresh.getFileHandle(safeName, {create: true});
            const writable = await fileHandle.createWritable();
            await writable.write(blob);
            await writable.close();
            const folderName = fresh.name || picked.name || 'Selected folder';
            return {
              saved: true,
              modeUsed: 'folder',
              locationLabel: folderName,
              message: `Saved "${safeName}" to folder "${folderName}".`,
            };
          }
        }
      }
    } catch (err) {
      const errName = err instanceof DOMException ? err.name : (err as {name?: string})?.name;
      if (errName === 'AbortError') {
        return {
          saved: false,
          cancelled: true,
          modeUsed: 'folder',
          locationLabel: 'Cancelled',
          message: 'Report save cancelled.',
        };
      }
      // Fall through to browser download on SecurityError / unsupported environments
    }
    triggerLegacyDownload(blob, safeName);
    return {
      saved: true,
      modeUsed: 'default',
      locationLabel: 'Browser Downloads',
      message: `Saved "${safeName}" to your browser Downloads folder (selected folder was unavailable here).`,
    };
  }

  if (mode === 'prompt' && win?.showSaveFilePicker) {
    try {
      const handle = await win.showSaveFilePicker({
        suggestedName: safeName,
        types: getFilePickerTypes(safeName, blob.type),
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return {
        saved: true,
        modeUsed: 'prompt',
        locationLabel: 'Chosen location',
        message: `Saved "${safeName}" to your chosen location.`,
      };
    } catch (err) {
      const errName = err instanceof DOMException ? err.name : (err as {name?: string})?.name;
      if (errName === 'AbortError') {
        return {
          saved: false,
          cancelled: true,
          modeUsed: 'prompt',
          locationLabel: 'Cancelled',
          message: 'Report save cancelled.',
        };
      }
      // Fall through to standard download if picker is blocked (e.g., cross-origin iframe)
      triggerLegacyDownload(blob, safeName);
      return {
        saved: true,
        modeUsed: 'default',
        locationLabel: 'Browser Downloads',
        message: `Downloaded "${safeName}" to your browser Downloads folder (Save As dialog was unavailable here).`,
      };
    }
  }

  if (mode === 'share' && typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof File === 'function') {
    try {
      const file = new File([blob], safeName, {type: blob.type || 'application/octet-stream'});
      const canShare =
        typeof navigator.canShare !== 'function' || navigator.canShare({files: [file]});
      if (canShare) {
        await navigator.share({
          files: [file],
          title: safeName,
        });
        return {
          saved: true,
          modeUsed: 'share',
          locationLabel: 'Share / Files app',
          message: `Shared "${safeName}" to your chosen app or folder.`,
        };
      }
    } catch (err) {
      const errName = err instanceof DOMException ? err.name : (err as {name?: string})?.name;
      if (errName === 'AbortError') {
        return {
          saved: false,
          cancelled: true,
          modeUsed: 'share',
          locationLabel: 'Cancelled',
          message: 'Report save cancelled.',
        };
      }
      // Fall through to browser download
    }
  }

  triggerLegacyDownload(blob, safeName);
  return {
    saved: true,
    modeUsed: 'default',
    locationLabel: 'Browser Downloads',
    message: `Downloaded "${safeName}" to your browser Downloads folder.`,
  };
}
