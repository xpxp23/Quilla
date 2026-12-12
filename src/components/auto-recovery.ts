import { documentTextMatches } from "../utils/document-text";
import { pathKey } from "../utils/path-key";
import { invoke } from "@tauri-apps/api/core";

export interface RecoverySnapshot {
  sessionId: string;
  filePath: string | null;
  content: string;
  timestamp: number;
  title: string;
}

export interface TextDeltaPayload {
  fromChar: number;
  toChar: number;
  insert: string;
}

interface DiskDraftRecord {
  key: string;
  filePath: string | null;
  content: string;
  timestamp: number;
  title: string;
}

const STORAGE_KEY = "typora_auto_recovery_snapshots_v2";
const LEGACY_KEY = "typora_auto_recovery_snapshot";
const ACTIVE_SESSIONS_KEY = "quilla_active_sessions_v1";

// 当前窗口实例唯一会话 ID，确保多窗口并发编辑不同文件时快照互不覆盖
const CURRENT_SESSION_ID = `win-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

/**
 * 维护活跃窗口会话心跳锁，防止新建独立窗口时误将原窗口正在活跃编辑的文档当成崩溃快照弹出提示 (Bug 3 修复)
 */
function initActiveSessionHeartbeat() {
  if (typeof window === "undefined") return;

  const beat = () => {
    try {
      const raw = localStorage.getItem(ACTIVE_SESSIONS_KEY);
      const map: Record<string, number> = raw ? JSON.parse(raw) : {};
      const now = Date.now();
      for (const [sid, ts] of Object.entries(map)) {
        if (now - ts > 12000) {
          delete map[sid];
        }
      }
      map[CURRENT_SESSION_ID] = now;
      localStorage.setItem(ACTIVE_SESSIONS_KEY, JSON.stringify(map));
    } catch {
      // ignore storage quota errors
    }
  };

  beat();
  const heartbeatTimer = window.setInterval(beat, 8000);
  window.addEventListener("focus", beat);
  window.addEventListener("unload", () => {
    window.clearInterval(heartbeatTimer);
    try {
      const raw = localStorage.getItem(ACTIVE_SESSIONS_KEY);
      if (raw) {
        const map: Record<string, number> = JSON.parse(raw);
        delete map[CURRENT_SESSION_ID];
        localStorage.setItem(ACTIVE_SESSIONS_KEY, JSON.stringify(map));
      }
    } catch {
      // ignore
    }
  });
}

export function isSessionAliveInOtherWindow(sessionId?: string): boolean {
  if (!sessionId || sessionId === CURRENT_SESSION_ID || sessionId === "legacy" || sessionId === "disk-recovery") {
    return false;
  }
  try {
    const raw = localStorage.getItem(ACTIVE_SESSIONS_KEY);
    if (!raw) return false;
    const map: Record<string, number> = JSON.parse(raw);
    const lastSeen = map[sessionId];
    return typeof lastSeen === "number" && Date.now() - lastSeen < 12000;
  } catch {
    return false;
  }
}

initActiveSessionHeartbeat();

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function readSnapshotMap(): Record<string, RecoverySnapshot> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const map: Record<string, RecoverySnapshot> = raw ? JSON.parse(raw) : {};
    const legacyRaw = localStorage.getItem(LEGACY_KEY);
    if (legacyRaw) {
      try {
        const legacy = JSON.parse(legacyRaw);
        if (legacy && legacy.content) {
          map["legacy"] = {
            sessionId: "legacy",
            filePath: legacy.filePath || null,
            content: legacy.content,
            timestamp: legacy.timestamp || Date.now(),
            title: legacy.title || "未命名文档",
          };
        }
      } catch {}
    }
    return map;
  } catch {
    return {};
  }
}

function writeSnapshotMap(map: Record<string, RecoverySnapshot>) {
  try {
    const entries = Object.entries(map).sort((a, b) => b[1].timestamp - a[1].timestamp);
    const trimmedMap: Record<string, RecoverySnapshot> = {};
    for (const [k, v] of entries.slice(0, 8)) {
      trimmedMap[k] = v;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmedMap));
  } catch (e) {
    try {
      const entries = Object.entries(map).sort((a, b) => b[1].timestamp - a[1].timestamp);
      if (entries.length > 0) {
        const [k, v] = entries[0];
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ [k]: v }));
      }
    } catch {
      console.warn("本地存储配额已满，已自动交由 Rust 磁盘快照兜底:", e);
    }
  }
}

interface PendingSnapshotItem {
  bucketKey: string;
  filePath: string | null;
  content: string;
  title: string;
}

let pendingPersistTimer: ReturnType<typeof setTimeout> | null = null;
let lastBatchStartedAt = 0;
let diskOperations = Promise.resolve();

function queueDiskOperation(operation: () => Promise<unknown>) {
  diskOperations = diskOperations.then(operation).then(() => {}, () => {});
}

function draftBucketKey(filePath: string | null, tabId?: string): string {
  return `${CURRENT_SESSION_ID}::${tabId ?? "tab"}::${filePath ? pathKey(filePath) : "untitled"}`;
}
const pendingSnapshots = new Map<string, PendingSnapshotItem>();
const initializedRopeKeys = new Set<string>();

function flushPendingRecoverySnapshot() {
  if (pendingPersistTimer) {
    clearTimeout(pendingPersistTimer);
    pendingPersistTimer = null;
  }
  if (pendingSnapshots.size === 0) return;

  lastBatchStartedAt = 0;
  const batch = Array.from(pendingSnapshots.values());
  pendingSnapshots.clear();

  const map = readSnapshotMap();
  const now = Date.now();
  for (const item of batch) {
    map[item.bucketKey] = {
      sessionId: CURRENT_SESSION_ID,
      filePath: item.filePath,
      content: item.content,
      timestamp: now,
      title: item.title,
    };
    initializedRopeKeys.add(item.bucketKey);

    queueDiskOperation(() => invoke("sync_document_buffer", {
      content: item.content,
      fileId: item.bucketKey,
      filePath: item.filePath,
      title: item.title,
      persistDisk: true,
    }));
  }
  writeSnapshotMap(map);
}

// 窗口失焦时延迟一帧落盘（避免拖拽瞬间阻塞帧），关闭前同步落盘防丢
if (typeof window !== "undefined") {
  window.addEventListener("blur", () => {
    setTimeout(() => flushPendingRecoverySnapshot(), 16);
  });
  window.addEventListener("beforeunload", () => {
    flushPendingRecoverySnapshot();
  });
}

/**
 * 实时在后台按当前窗口会话与文件路径保存脏内容快照（采用 1500ms 闲置防抖与失焦立即刷盘，
 * 彻底解耦高频打字与 localStorage / 磁盘 I/O 序列化，并使用统一的 bucketKey 驱动 Ropey 增量同步）
 */
export function saveRecoverySnapshot(
  filePath: string | null,
  content: string,
  title: string,
  deltas?: TextDeltaPayload[],
  tabId?: string
) {
  const bucketKey = draftBucketKey(filePath, tabId);

  // 若携带增量字符区间变更且该 bucketKey 已在 Rust Ropey 中初始化，则按同一键名轻量更新内存 Rope
  if (deltas && deltas.length > 0 && initializedRopeKeys.has(bucketKey)) {
    queueDiskOperation(() => invoke("sync_document_buffer", {
      deltas,
      fileId: bucketKey,
      filePath,
      title,
      persistDisk: false,
    }));
  }

  pendingSnapshots.set(bucketKey, {
    bucketKey,
    filePath,
    content,
    title,
  });

  if (pendingPersistTimer) {
    clearTimeout(pendingPersistTimer);
  }
  const now = Date.now();
  if (!lastBatchStartedAt) lastBatchStartedAt = now;
  pendingPersistTimer = setTimeout(
    flushPendingRecoverySnapshot,
    Math.max(0, Math.min(1500, 5000 - (now - lastBatchStartedAt)))
  );
}

/**
 * 当当前窗口的文件正常保存或放弃更改时，仅清除当前文件/会话对应的快照
 */
export function clearRecoverySnapshot(filePath?: string | null, tabId?: string) {
  const key = draftBucketKey(filePath ?? null, tabId);
  pendingSnapshots.delete(key);
  const reachedDisk = initializedRopeKeys.delete(key);
  if (pendingSnapshots.size === 0 && pendingPersistTimer) {
    clearTimeout(pendingPersistTimer);
    pendingPersistTimer = null;
    lastBatchStartedAt = 0;
  }
  if (!reachedDisk) return;
  const map = readSnapshotMap();
  if (Object.prototype.hasOwnProperty.call(map, key)) {
    delete map[key];
    writeSnapshotMap(map);
  }
  queueDiskOperation(() => invoke("clear_draft_snapshot", { fileId: key }));
}

/**
 * 合并读取 localStorage 与 Rust 磁盘兜底快照，按时间戳倒序返回全部候选快照列表
 */
export async function getAllRecoverySnapshotsAsync(): Promise<
  Array<{
    key: string;
    snapshot: RecoverySnapshot;
  }>
> {
  const map = readSnapshotMap();

  try {
    const diskRecords = await invoke<DiskDraftRecord[]>("load_draft_snapshots");
    if (Array.isArray(diskRecords)) {
      for (const rec of diskRecords) {
        if (!rec || !rec.key || typeof rec.content !== "string") continue;
        const existing = map[rec.key];
        if (!existing || rec.timestamp >= existing.timestamp) {
          map[rec.key] = {
            sessionId: existing?.sessionId || (rec.key.startsWith("win-") ? rec.key.split("::")[0] : "disk-recovery"),
            filePath: rec.filePath ?? null,
            content: rec.content,
            timestamp: rec.timestamp,
            title: rec.title || "未命名文档",
          };
        }
      }
    }
  } catch {
    // 浏览器环境或后端不可用时静默回退到 localStorage
  }

  const entries = Object.entries(map)
    .filter(([, snap]) => Boolean(snap && (snap.filePath || snap.content)))
    .sort((a, b) => b[1].timestamp - a[1].timestamp);

  return entries.map(([key, snapshot]) => ({ key, snapshot }));
}

/**
 * 兼容旧接口：返回最新的一份非其他活跃窗口占用的有效未保存草稿
 */
export async function getRecoverySnapshotAsync(): Promise<{
  key: string;
  snapshot: RecoverySnapshot;
} | null> {
  const all = await getAllRecoverySnapshotsAsync();
  for (const item of all) {
    if (isSessionAliveInOtherWindow(item.snapshot.sessionId)) {
      continue;
    }
    return item;
  }
  return null;
}

/**
 * 应用启动时检查是否存在未正常保存的快照：
 * 1. 自动跳过正在其他活跃窗口中编辑的会话草稿（彻底修复新建独立窗口误弹窗 Bug 3）；
 * 2. 遍历全部候选快照，若排在前面的快照与磁盘文件内容一致则自动清理并继续检查下一条（修复单条目盲区）。
 */
export async function checkAndPromptRecovery(
  onRecover: (snapshot: RecoverySnapshot) => void | Promise<void>,
  onDiscard?: () => void
) {
  const candidates = await getAllRecoverySnapshotsAsync();
  if (candidates.length === 0) return;

  const removeSpecificKey = (targetKey: string) => {
    const map = readSnapshotMap();
    delete map[targetKey];
    if (targetKey === "legacy") localStorage.removeItem(LEGACY_KEY);
    writeSnapshotMap(map);
    invoke("clear_draft_snapshot", { fileId: targetKey }).catch(() => {});
  };

  let matchedCandidate: { key: string; snapshot: RecoverySnapshot } | null = null;

  for (const cand of candidates) {
    const { key, snapshot } = cand;

    // 若该草稿属于当前仍在其他窗口活跃打开的会话，绝不抢占或弹窗提示
    if (isSessionAliveInOtherWindow(snapshot.sessionId)) {
      continue;
    }

    // 超过 7 天的陈旧快照自动清理并继续检查后续条目
    if (Date.now() - snapshot.timestamp > 7 * 24 * 3600 * 1000) {
      removeSpecificKey(key);
      continue;
    }

    // 若快照关联了本地文件且快照内容与磁盘文件内容完全一致，说明已保存，静默清理并继续检查下一条
    if (snapshot.filePath) {
      try {
        const diskContent = await invoke<string>("read_file_content", {
          path: snapshot.filePath,
        });
        if (documentTextMatches(snapshot.content, diskContent)) {
          removeSpecificKey(key);
          continue;
        }
      } catch {
        // 文件可能已被移动或删除，保留为可恢复候选
      }
    }

    matchedCandidate = cand;
    break;
  }

  if (!matchedCandidate) return;
  if (document.querySelector(".ty-recovery-banner")) return;

  const { key, snapshot } = matchedCandidate;

  const banner = document.createElement("div");
  banner.className = "ty-recovery-banner";
  const dateObj = new Date(snapshot.timestamp);
  const timeStr = `${dateObj.getMonth() + 1}月${dateObj.getDate()}日 ${dateObj.toLocaleTimeString(
    [],
    { hour: "2-digit", minute: "2-digit", second: "2-digit" }
  )}`;
  const safeTitle = escapeHtml(snapshot.title || "未命名文档");

  banner.innerHTML = `
    <div class="recovery-text">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>
      <span>发现未正常保存的文档快照: <strong>${safeTitle}</strong> (${timeStr})</span>
    </div>
    <div class="recovery-actions">
      <button type="button" class="recovery-btn btn-restore" title="恢复上次编辑内容">恢复草稿</button>
      <button type="button" class="recovery-btn btn-discard" title="永久丢弃此快照">丢弃</button>
    </div>
  `;

  let restoring = false;
  banner.querySelector(".btn-restore")?.addEventListener("click", async () => {
    if (restoring) return;
    restoring = true;
    try {
      await onRecover(snapshot);
      flushPendingRecoverySnapshot();
      await diskOperations;
      removeSpecificKey(key);
      banner.remove();
    } finally {
      restoring = false;
    }
  });

  banner.querySelector(".btn-discard")?.addEventListener("click", () => {
    if (restoring) return;
    removeSpecificKey(key);
    banner.remove();
    onDiscard?.();
  });

  const editorPane =
    document.getElementById("content") ||
    document.getElementById("write-wrapper") ||
    document.getElementById("editor-pane");
  if (editorPane) {
    editorPane.insertBefore(banner, editorPane.firstChild);
  }
}
