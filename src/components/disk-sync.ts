import { invoke } from "@tauri-apps/api/core";
import { pathKey } from "../utils/path-key";
import type { DocumentTab, TabsManager } from "./tabs-manager";

export interface WorkspaceChanges {
  paths: string[];
  root?: string;
  kind: string;
  tree_changed?: boolean;
}

interface Options {
  tabs(): TabsManager | null;
  busy(tab: DocumentTab): boolean;
  accept(tab: DocumentTab, disk: string): void;
  missing(tab: DocumentTab): void;
  unavailable(tab: DocumentTab): void;
}

/**
 * Disk notifications can arrive twice (another window and the OS watcher),
 * out of order, or while a save dialog is open. A read belongs to one tab
 * and one saved baseline. Never apply it to whoever currently has focus.
 */
export class DiskSync {
  private latest = new WeakMap<DocumentTab, object>();
  private deferred = new WeakSet<DocumentTab>();

  constructor(private options: Options) {}

  changed(paths: string[]) {
    const keys = new Set(paths.map((path) => pathKey(path).replace(/\/+$/, "")));
    for (const tab of this.options.tabs()?.getAllTabs() ?? []) {
      if (!tab.filePath) continue;
      // A directory move can deliver only its parent path, with no events for
      // open descendants. Walk each tab's ancestors, avoiding a paths × tabs scan.
      let key = pathKey(tab.filePath);
      while (key) {
        if (keys.has(key)) {
          void this.read(tab);
          break;
        }
        const end = key.lastIndexOf("/");
        if (end <= 0) break;
        key = key.slice(0, end);
      }
    }
  }

  released(tab: DocumentTab) {
    if (this.deferred.delete(tab) && this.options.tabs()?.getAllTabs().includes(tab)) {
      void this.read(tab);
    }
  }

  private async read(tab: DocumentTab) {
    const path = tab.filePath;
    if (!path) return;
    const token = {};
    this.latest.set(tab, token);
    if (this.options.busy(tab)) {
      this.deferred.add(tab);
      return;
    }
    const baseline = tab.savedContent;
    let disk: string | undefined;
    let missing = false;
    try {
      disk = await invoke<string>("read_file_content", { path, readOnly: true });
    } catch (error) {
      missing = String(error).includes("QUILLA_FILE_MISSING");
    }
    if (this.latest.get(tab) !== token || tab.filePath !== path ||
        !this.options.tabs()?.getAllTabs().includes(tab)) return;
    if (this.options.busy(tab)) {
      this.deferred.add(tab);
      return;
    }
    if (tab.savedContent !== baseline) {
      // A write completed between request and reply. Re-read the new baseline.
      void this.read(tab);
      return;
    }
    if (typeof disk === "string") this.options.accept(tab, disk);
    else if (missing) this.options.missing(tab);
    else this.options.unavailable(tab);
  }
}
