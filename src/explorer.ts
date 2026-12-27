import * as v from "vscode";
import { relative, join, dirname, basename } from "node:path";
import type { Change } from "./git";
import type { FileDiscussion } from "./discussion";
import type { Review } from "./review";

export type Entry = {
  path: string;
  parent?: Entry;
  children: Entry[];
  file?: Change;
};
const colors: Record<string, string> = {
  A: "addedResourceForeground",
  M: "modifiedResourceForeground",
  D: "deletedResourceForeground",
  R: "renamedResourceForeground",
};
const labels: Record<string, string> = {
  A: "Added",
  M: "Modified",
  D: "Deleted",
  R: "Renamed",
  T: "Type changed",
};
export function counts(file: Change) {
  return file.binary ? "Binary" : "+" + file.added + "  −" + file.removed;
}
export class Explorer
  implements v.TreeDataProvider<Entry>, v.FileDecorationProvider
{
  private root: Entry = { path: "", children: [] };
  private nodes = new Map<string, Entry>();
  private marks = new Map<string, v.FileDecoration>();
  private treeEvent = new v.EventEmitter<void>();
  private badgeEvent = new v.EventEmitter<undefined>();
  readonly onDidChangeTreeData = this.treeEvent.event;
  readonly onDidChangeFileDecorations = this.badgeEvent.event;
  private folder = "";
  private comments = new Map<string, FileDiscussion>();
  private commentsOnly = false;
  private readonly segmenter = new Intl.Segmenter();
  hasComments(path: string) {
    return this.comments.has(path);
  }
  hasUnresolved(path: string) {
    return !!this.comments.get(path)?.open;
  }
  setComments(counts: Map<string, FileDiscussion>) {
    this.comments = counts;
    this.treeEvent.fire();
  }
  private reviewed = new Map<string, string>();
  private all?: string[];
  private changes?: Change[];
  private readonly siblings = new Map<string, string[]>();
  reset(
    folder = "",
    review?: Review,
    files: Change[] = [],
    all?: string[],
    commentsOnly = false,
  ) {
    this.commentsOnly = commentsOnly;
    if (this.all !== all || this.changes !== review?.changes) {
      this.changes = review?.changes;
      this.all = all;
      this.siblings.clear();
      const changed = new Set(review?.changes.map((f) => f.path));
      const seen = new Set<string>();
      for (const path of all ?? []) {
        if (changed.has(path)) continue;
        let child = path;
        while (!seen.has(child)) {
          seen.add(child);
          const dir = dirname(child);
          const parent = dir === "." ? "" : dir;
          const children = this.siblings.get(parent) ?? [];
          children.push(child);
          this.siblings.set(parent, children);
          if (!parent) break;
          child = parent;
        }
      }
    }
    this.folder = folder;
    this.reviewed = review?.reviewed ?? new Map();
    this.nodes.clear();
    this.marks.clear();
    this.root.children = [];
    const parents = new Map<string, { total: number; seen: number }>();
    for (const file of files) {
      const done = this.reviewed.has(file.path);
      const color = done
        ? "descriptionForeground"
        : "gitDecoration." + (colors[file.status] ?? colors.M);
      this.marks.set(
        file.path,
        new v.FileDecoration(
          done ? "✓" : file.status,
          "Branchlight · " +
            (done ? "Reviewed" : (labels[file.status] ?? file.status)) +
            " · " +
            counts(file),
          new v.ThemeColor(color),
        ),
      );
      for (let dir = dirname(file.path); dir !== "."; dir = dirname(dir)) {
        const progress = parents.get(dir) ?? { total: 0, seen: 0 };
        progress.total++;
        if (done) progress.seen++;
        parents.set(dir, progress);
      }
      let parent = this.root;
      let path = "";
      for (const part of file.path.split("/")) {
        path = path ? path + "/" + part : part;
        let node = this.nodes.get(path);
        if (!node) {
          node = {
            path,
            parent: parent === this.root ? undefined : parent,
            children: [],
          };
          this.nodes.set(path, node);
          parent.children.push(node);
        }
        parent = node;
      }
      parent.file = file;
    }
    for (const [path, { total, seen }] of parents) {
      const done = seen === total;
      this.marks.set(
        path,
        new v.FileDecoration(
          done ? "✓" : "●",
          "Branchlight · " + seen + "/" + total + " reviewed",
          new v.ThemeColor(
            done ? "descriptionForeground" : "textLink.foreground",
          ),
        ),
      );
    }
    this.treeEvent.fire();
    this.badgeEvent.fire(undefined);
  }
  provideFileDecoration(uri: v.Uri) {
    if (uri.scheme === "file" && this.folder)
      return this.marks.get(relative(this.folder, uri.fsPath));
  }
  getChildren(entry?: Entry) {
    const parent = entry ?? this.root;
    const extra = this.siblings.get(parent.path);
    if (!extra) return parent.children;
    const children = [...parent.children];
    for (const path of extra) {
      if (this.nodes.has(path)) continue;
      children.push({ path, parent: entry, children: [] });
    }
    return children.sort(
      (a, b) =>
        Number(this.isFolder(b)) - Number(this.isFolder(a)) ||
        a.path.localeCompare(b.path),
    );
  }
  private isFolder(entry: Entry) {
    return entry.children.length > 0 || this.siblings.has(entry.path);
  }
  getParent(entry: Entry) {
    return entry.parent;
  }
  find(path: string) {
    return this.nodes.get(path);
  }
  getTreeItem(entry: Entry) {
    const f = entry.file;
    const item = new v.TreeItem(
      v.Uri.file(join(this.folder, entry.path)),
      !this.isFolder(entry)
        ? v.TreeItemCollapsibleState.None
        : entry.children.length
          ? v.TreeItemCollapsibleState.Expanded
          : v.TreeItemCollapsibleState.Collapsed,
    );
    item.id = entry.path;
    if (!f && !this.isFolder(entry)) {
      item.contextValue = "unchanged";
      item.command = {
        command: "branchlight.source",
        title: "Open Working File",
        arguments: [entry],
      };
    }
    if (f) {
      const reviewed = this.reviewed.has(f.path);
      item.contextValue =
        f.status === "D"
          ? reviewed
            ? "reviewedDeleted"
            : "deleted"
          : reviewed
            ? "reviewed"
            : "change";
      item.description = reviewed ? "Reviewed" : counts(f);
      item.label = basename(f.path);
      item.tooltip =
        (f.oldPath !== f.path ? f.oldPath + " → " : "") +
        f.path +
        " · " +
        counts(f);
      const stats = this.comments.get(f.path);
      if (stats) {
        const { open, resolved } = stats;
        const status = [
          open && open + " open",
          resolved && resolved + " resolved",
        ]
          .filter(Boolean)
          .join(" · ");
        item.description += "  ·  " + status;
        item.tooltip += "\nGitHub threads · " + status;
        if (this.commentsOnly && !open && resolved) {
          const name = basename(f.path);
          item.label = Array.from(
            this.segmenter.segment(name),
            (part) => part.segment + "\u0336",
          ).join("");
          item.accessibilityInformation = {
            label: name + " · " + item.description,
          };
        }
      }
      if (reviewed)
        item.iconPath = new v.ThemeIcon(
          "check",
          new v.ThemeColor("testing.iconPassed"),
        );
      item.command = {
        command: "branchlight.open",
        title: "Open Branch Diff",
        arguments: [entry],
      };
    }
    return item;
  }
  dispose() {
    this.treeEvent.dispose();
    this.badgeEvent.dispose();
  }
}
