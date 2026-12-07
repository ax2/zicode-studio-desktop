import { create } from "zustand";
import { t } from "../../shared/i18n";

export interface WorkspaceBackup {
  formatVersion?: number;
  id: string;
  workspaceId: string;
  workspaceRoot: string;
  createdAt: string;
  sizeBytes: number;
  apps: string[];
  contentSha256?: string;
  damaged?: boolean;
}

const BACKUP_APPS = new Set([
  "sessions",
  "notes",
  "artifacts",
  "tasks",
  "automation",
  "finance",
  "idphoto",
  "imagetools",
  "clipboard",
  "habits",
  "watch",
]);

export function hasRestorableBackupMetadata(backup: WorkspaceBackup): boolean {
  if (
    backup.damaged ||
    backup.apps.length === 0 ||
    new Set(backup.apps).size !== backup.apps.length ||
    !backup.apps.every((app) => BACKUP_APPS.has(app)) ||
    (backup.formatVersion !== undefined && ![1, 2].includes(backup.formatVersion))
  ) {
    return false;
  }
  if (backup.formatVersion === 2 && !backup.contentSha256) return false;
  return backup.contentSha256 === undefined || /^[a-f\d]{64}$/i.test(backup.contentSha256);
}

export interface BackupStoreOptions {
  invoke?(command: string, params?: Record<string, unknown>): Promise<unknown>;
  getWorkspaceId?(): string | undefined;
}

interface BackupState {
  workspaceId: string | null;
  backups: WorkspaceBackup[];
  queuedBackupId: string | null;
  unconfirmedRestoreId: string | null;
  available: boolean;
  loading: boolean;
  creating: boolean;
  deletingId: string | null;
  restoringId: string | null;
  status: string;
  error: string;
  syncWorkspace(): void;
  load(): Promise<void>;
  createBackup(): Promise<void>;
  deleteBackup(id: string, expectedWorkspaceId?: string): Promise<void>;
  restoreBackup(id: string, expectedWorkspaceId?: string): Promise<void>;
}

function resolveInvoke(options: BackupStoreOptions): BackupStoreOptions["invoke"] | null {
  if (options.invoke) return options.invoke;
  const tauriInvoke = (
    globalThis as {
      __TAURI__?: { core?: { invoke?: BackupStoreOptions["invoke"] } };
    }
  ).__TAURI__?.core?.invoke;
  return tauriInvoke ?? null;
}

function isBackupRecord(value: unknown, workspaceId: string): value is WorkspaceBackup {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const backup = value as Record<string, unknown>;
  return (
    typeof backup.id === "string" &&
    backup.id.length > 0 &&
    backup.workspaceId === workspaceId &&
    typeof backup.workspaceRoot === "string" &&
    typeof backup.createdAt === "string" &&
    Number.isFinite(Date.parse(backup.createdAt)) &&
    typeof backup.sizeBytes === "number" &&
    Number.isFinite(backup.sizeBytes) &&
    backup.sizeBytes >= 0 &&
    (backup.formatVersion === undefined ||
      (typeof backup.formatVersion === "number" && Number.isInteger(backup.formatVersion))) &&
    (backup.contentSha256 === undefined || typeof backup.contentSha256 === "string") &&
    (backup.damaged === undefined || typeof backup.damaged === "boolean") &&
    Array.isArray(backup.apps) &&
    backup.apps.every((app: unknown) => typeof app === "string") &&
    (backup.damaged === true ||
      (backup.apps.length > 0 &&
        new Set(backup.apps).size === backup.apps.length &&
        backup.apps.every((app: string) => BACKUP_APPS.has(app))))
  );
}

const queuedMessage = () => t("Restore queued. Restart ZiCode Studio to apply the backup.");

interface RestoreRequest {
  requestId: string;
  workspaceId: string;
  backupId: string;
}

function isRestoreRequest(value: unknown, workspaceId: string): value is RestoreRequest {
  if (!value || typeof value !== "object") return false;
  const request = value as Partial<RestoreRequest>;
  return typeof request.requestId === "string" && /^[a-f\d]{32}$/i.test(request.requestId) &&
    request.workspaceId === workspaceId && typeof request.backupId === "string" && request.backupId.length > 0;
}

function isRestoreReport(value: unknown, backupId: string): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const report = value as Record<string, unknown>;
  return (
    report.backupId === backupId &&
    typeof report.preRestoreBackupId === "string" &&
    report.preRestoreBackupId.length > 0 &&
    Array.isArray(report.apps) &&
    report.apps.every((app: unknown) => typeof app === "string") &&
    typeof report.sizeBytes === "number" &&
    Number.isFinite(report.sizeBytes) &&
    report.sizeBytes >= 0
  );
}

export function createBackupStore(options: BackupStoreOptions = {}) {
  const invoke = resolveInvoke(options);
  const getWorkspaceId = options.getWorkspaceId ?? (() => undefined);

  return create<BackupState>()((set, get) => {
    let scopeEpoch = 0;
    let loadRequest = 0;
    const currentWorkspace = () => getWorkspaceId() ?? null;
    const syncWorkspace = () => {
      const workspaceId = currentWorkspace();
      if (get().workspaceId !== workspaceId) {
        scopeEpoch += 1;
        loadRequest += 1;
        set({
          workspaceId,
          backups: [],
          queuedBackupId: null,
          unconfirmedRestoreId: null,
          loading: false,
          creating: false,
          deletingId: null,
          restoringId: null,
          status: "",
          error: "",
        });
      }
      return workspaceId;
    };
    const isCurrent = (workspaceId: string, epoch: number) =>
      currentWorkspace() === workspaceId &&
      get().workspaceId === workspaceId &&
      scopeEpoch === epoch;

    return {
      workspaceId: null,
      backups: [],
      queuedBackupId: null,
      unconfirmedRestoreId: null,
      available: Boolean(invoke),
      loading: false,
      creating: false,
      deletingId: null,
      restoringId: null,
      status: "",
      error: "",
      syncWorkspace() {
        syncWorkspace();
      },

      async load() {
        const workspaceId = syncWorkspace();
        if (!workspaceId || !invoke) return;
        const epoch = scopeEpoch;
        const request = ++loadRequest;
        set({ loading: true, error: "" });
        const ownsRead = () => isCurrent(workspaceId, epoch) && request === loadRequest;
        const readBackups = async () => {
          const result = await invoke("list_workspace_backups", { workspaceId });
          if (!ownsRead()) return;
          if (
            !Array.isArray(result) ||
            !result.every((backup) => isBackupRecord(backup, workspaceId))
          ) {
            throw new Error(t("Could not load workspace backups."));
          }
          set({ backups: result });
        };
        const readRestore = async () => {
          const outcome = await invoke("workspace_restore_outcome", { workspaceId });
          if (!ownsRead()) return;
          if (outcome && typeof outcome === "object" && "pending" in outcome) {
            if (!isRestoreRequest(outcome.pending, workspaceId)) {
              throw new Error(t("Could not load workspace backups."));
            }
            set({
              queuedBackupId: outcome.pending.backupId,
              unconfirmedRestoreId: null,
              status: queuedMessage(),
            });
            return;
          }
          const { queuedBackupId, status } = get();
          if (outcome === null) {
            set({ queuedBackupId: null, unconfirmedRestoreId: null, status: queuedBackupId ? "" : status });
            return;
          }
          if (
            outcome &&
            typeof outcome === "object" &&
            "workspaceId" in outcome &&
            outcome.workspaceId === workspaceId &&
            "report" in outcome &&
            outcome.report &&
            typeof outcome.report === "object" &&
            "backupId" in outcome.report &&
            typeof outcome.report.backupId === "string" &&
            isRestoreReport(outcome.report, outcome.report.backupId)
          ) {
            set({
              queuedBackupId: null,
              unconfirmedRestoreId: null,
              status: !status || queuedBackupId ? t("Workspace restored from backup.") : status,
            });
            return;
          }
          throw new Error(t("Could not load workspace backups."));
        };
        const reads = await Promise.allSettled([readBackups(), readRestore()]);
        if (!ownsRead()) return;
        const failure = reads.find(result => result.status === "rejected");
        set({ loading: false, error: failure ? friendlyBackupError(failure.reason) : "" });
      },

      async createBackup() {
        const workspaceId = syncWorkspace();
        if (!workspaceId || !invoke || get().creating || get().deletingId || get().restoringId)
          return;
        const epoch = scopeEpoch;
        loadRequest += 1;
        set({ creating: true, loading: false, status: "", error: "" });
        try {
          const created = await invoke("create_workspace_backup", {
            workspaceId,
          });
          if (!isBackupRecord(created, workspaceId) || created.damaged) {
            throw new Error(
              t(
                "Backup result could not be confirmed. Refresh the backup list before trying again.",
              ),
            );
          }
          if (isCurrent(workspaceId, epoch)) {
            set({ status: t("Workspace backup created") });
            await get().load();
          }
        } catch (error) {
          if (isCurrent(workspaceId, epoch)) set({ error: friendlyBackupError(error) });
        } finally {
          if (isCurrent(workspaceId, epoch)) set({ creating: false });
        }
      },

      async deleteBackup(id, expectedWorkspaceId) {
        const workspaceId = syncWorkspace();
        if (
          !workspaceId ||
          get().queuedBackupId === id ||
          get().unconfirmedRestoreId === id ||
          (expectedWorkspaceId && expectedWorkspaceId !== workspaceId) ||
          !invoke ||
          get().creating ||
          get().deletingId ||
          get().restoringId
        )
          return;
        const epoch = scopeEpoch;
        loadRequest += 1;
        set({ deletingId: id, loading: false, error: "" });
        try {
          await invoke("delete_workspace_backup", { workspaceId, backupId: id });
          if (isCurrent(workspaceId, epoch)) await get().load();
        } catch (error) {
          if (isCurrent(workspaceId, epoch)) set({ error: friendlyBackupError(error) });
        } finally {
          if (isCurrent(workspaceId, epoch)) set({ deletingId: null });
        }
      },

      async restoreBackup(id, expectedWorkspaceId) {
        const workspaceId = syncWorkspace();
        if (
          !workspaceId ||
          get().queuedBackupId ||
          get().unconfirmedRestoreId ||
          (expectedWorkspaceId && expectedWorkspaceId !== workspaceId) ||
          !invoke ||
          get().creating ||
          get().deletingId ||
          get().restoringId
        )
          return;
        const epoch = scopeEpoch;
        loadRequest += 1;
        set({ restoringId: id, loading: false, status: "", error: "" });
        try {
          const report = await invoke("restore_workspace_backup", {
            workspaceId,
            backupId: id,
          });
          if (!isRestoreRequest(report, workspaceId) || report.backupId !== id) {
            throw new Error(
              t(
                "Restore result could not be confirmed. Inspect workspace data before trying again.",
              ),
            );
          }
          if (isCurrent(workspaceId, epoch)) {
            set({ queuedBackupId: id, status: queuedMessage() });
            await get().load();
          }
        } catch (error) {
          if (isCurrent(workspaceId, epoch)) {
            // A missing response can arrive after the Host has queued the restore.
            set({ unconfirmedRestoreId: id });
            await get().load();
            if (isCurrent(workspaceId, epoch) && !get().queuedBackupId && !get().error) {
              set({ error: friendlyBackupError(error) });
            }
          }
        } finally {
          if (isCurrent(workspaceId, epoch)) set({ restoringId: null });
        }
      },
    };
  });
}

export type BackupStore = ReturnType<typeof createBackupStore>;

export function formatBackupSize(bytes: unknown): string {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let unit = 0;
  let size = value;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit === 0 || size >= 100 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`;
}

/**
 * Map raw Rust errors from workspace backup commands to friendly localized
 * messages so users see understandable feedback instead of internal strings.
 */
export function friendlyBackupError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const rollbackPath =
    /^Rollback incomplete after restore failure: .*; previous data remains in (.+)$/s.exec(
      message,
    )?.[1];
  if (rollbackPath) {
    return `${t("Restore rollback did not finish. Stop using this workspace and keep its backups. Recovery files:")} ${rollbackPath}`;
  }
  const fallbacks: Array<[RegExp, string]> = [
    [/cannot read backups/i, t("Could not load workspace backups.")],
    [/cannot delete backup/i, t("Could not delete the backup.")],
    [/cannot (serialize|write|finalize) backup/i, t("Could not create the backup.")],
    [/backup does not exist/i, t("The backup no longer exists.")],
    [
      /backup metadata is missing|backup metadata is invalid/i,
      t("The backup is damaged or incomplete."),
    ],
    [
      /backup does not belong to this workspace/i,
      t("The backup belongs to a different workspace."),
    ],
    [
      /^Restore rolled back after failure:/i,
      t("Restore failed; the previous workspace data was put back."),
    ],
    [/^Backup contains unsupported entry:/i, t("The backup is damaged or incomplete.")],
    [/cannot replace /i, t("Could not restore the backup data.")],
    [/backup contains no restorable app data/i, t("The backup contains no restorable app data.")],
  ];
  for (const [pattern, friendly] of fallbacks) {
    if (pattern.test(message)) return friendly;
  }
  return message;
}
