import * as v from "vscode";
import { reviewPage } from "./reviewPage";
import { basename, join } from "node:path";
import { anchorLine, DiscussionClient, type Discussion } from "./discussion";
import { type Comparison, Repository } from "./git";

type Target = { diff: Comparison; pr?: number };
const author = (row: Discussion) => row.messages[0].author?.login ?? "Unknown";
const summary = (row: Discussion) =>
  row.messages[0].body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/[#*>\r\n]+/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 120);
const contents = (row: Discussion) =>
  row.messages
    .map((m) =>
      [m.author?.login ?? "Unknown", m.createdAt, m.url, "", m.body].join("\n"),
    )
    .join("\n\n---\n\n");

export class Inbox implements v.TreeDataProvider<Discussion>, v.Disposable {
  private rows: Discussion[] = [];
  private readonly events = new v.EventEmitter<void>();
  readonly onDidChangeTreeData = this.events.event;
  private readonly view = v.window.createTreeView("branchlight.discussion", {
    treeDataProvider: this,
  });
  private panel?: v.WebviewPanel;
  private generation = 0;
  private request = 0;
  private path?: string;
  get activePath() {
    return this.panel?.active ? this.path : undefined;
  }
  updateReviewed(reviewed: boolean) {
    if (this.panel) void this.panel.webview.postMessage({ reviewed });
  }
  private target?: Target;
  private readonly subscriptions: v.Disposable[] = [];
  private readonly documents = new Map<string, string>();
  constructor(
    private readonly ctx: v.ExtensionContext,
    private readonly showDiff: (
      path: string,
      focus?: Discussion,
      native?: boolean,
    ) => Promise<void>,
    private readonly onFocus: () => void,
  ) {
    const command = v.commands.registerCommand;
    this.subscriptions.push(
      this.view,
      this.events,
      v.workspace.registerTextDocumentContentProvider(
        "branchlight-discussion",
        {
          provideTextDocumentContent: (uri) =>
            this.documents.get(uri.toString()) ?? "",
        },
      ),
      v.workspace.onDidCloseTextDocument((doc) =>
        this.documents.delete(doc.uri.toString()),
      ),
      command("branchlight.discussionRefresh", () => this.load(this.target)),
      command("branchlight.linear", () => this.connect()),
      command("branchlight.read", (row: Discussion) => this.read(row)),
      command("branchlight.web", (row: Discussion) => {
        const uri = v.Uri.parse(row.messages[0].url);
        if (uri.scheme === "https") return v.env.openExternal(uri);
      }),
      command("branchlight.locate", (row: Discussion) =>
        this.showDiff(row.path!, row),
      ),
    );
  }
  dispose() {
    this.generation++;
    this.close();
    for (const sub of this.subscriptions) sub.dispose();
  }
  getChildren() {
    return this.rows;
  }
  getTreeItem(row: Discussion) {
    const item = new v.TreeItem(summary(row) || author(row));
    item.description = [
      row.resolved ? "Resolved" : row.outdated ? "Outdated" : "",
      row.source,
      author(row) === row.source.toLowerCase() ? "" : author(row),
      row.path ? basename(row.path) + (row.line ? ":" + row.line : "") : "",
      row.messages.length > 1 ? "×" + row.messages.length : "",
    ]
      .filter(Boolean)
      .join(" · ");
    item.tooltip = contents(row).slice(0, 2500);
    item.iconPath = new v.ThemeIcon(
      row.resolved
        ? "pass"
        : row.outdated
          ? "history"
          : row.path
            ? "comment-discussion"
            : "comment",
    );
    item.contextValue =
      row.path &&
      this.target?.diff.changes.some((file) => file.path === row.path)
        ? "anchored"
        : "general";
    item.command = {
      command:
        item.contextValue === "anchored" && row.line && !row.outdated
          ? "branchlight.locate"
          : "branchlight.read",
      title: "Read Discussion",
      arguments: [row],
    };
    return item;
  }
  private async read(row: Discussion) {
    const uri = v.Uri.from({
      scheme: "branchlight-discussion",
      path: "/" + row.source + " · " + author(row) + ".md",
      query: encodeURIComponent(row.messages[0].url) + "-" + this.generation,
    });
    this.documents.set(uri.toString(), contents(row));
    await v.window.showTextDocument(uri, { preview: true });
  }
  private async connect() {
    const key = await v.window.showInputBox({
      title: "Linear · Personal API key",
      prompt: "Use a read-only key. Submit an empty value to disconnect.",
      password: true,
      ignoreFocusOut: true,
    });
    if (key === undefined) return;
    if (key.trim()) await this.ctx.secrets.store("linear", key.trim());
    else await this.ctx.secrets.delete("linear");
    await this.load(this.target);
  }
  async load(target?: Target) {
    const generation = ++this.generation;
    this.target = target;
    if (!target || this.panel) this.close();
    this.rows = [];
    this.events.fire();
    this.view.description = undefined;
    this.view.message = target?.pr
      ? "Loading discussions…"
      : "No pull request detected.";
    if (!target?.pr) return;
    try {
      const client = new DiscussionClient(target.diff.root);
      const { rows, keys } = await client.github(target.pr);
      if (generation !== this.generation) return;
      const token =
        (await this.ctx.secrets.get("linear")) || process.env.LINEAR_API_KEY;
      const status: string[] = [];
      if (keys.length && !token)
        status.push("Connect Linear for " + keys.join(", "));
      if (token) {
        const results = await Promise.allSettled(
          keys.map((key) => client.linear(key, token)),
        );
        results.forEach((result, i) => {
          if (result.status === "fulfilled") rows.push(...result.value);
          else status.push("Unavailable · " + keys[i]);
        });
      }
      if (generation !== this.generation) return;
      this.rows = rows.sort(
        (a, b) =>
          Number(!!a.resolved) - Number(!!b.resolved) ||
          b.messages[b.messages.length - 1].createdAt.localeCompare(
            a.messages[a.messages.length - 1].createdAt,
          ),
      );
      this.view.description = String(rows.length);
      this.view.message =
        status.join(" · ") || (rows.length ? undefined : "No discussions.");
      this.events.fire();
      const tab = v.window.tabGroups.activeTabGroup.activeTab?.input;
      if (
        tab instanceof v.TabInputTextDiff &&
        tab.original.scheme === "branchlight"
      ) {
        const side = JSON.parse(tab.original.query);
        if (
          side.root === target.diff.root &&
          this.rows.some((r) => r.path === side.file && r.line && !r.outdated)
        )
          await this.showDiff(side.file);
      }
    } catch {
      if (generation === this.generation)
        this.view.message =
          "Could not load discussions. Check GitHub CLI access and refresh.";
    }
  }

  close() {
    this.request++;
    this.panel?.dispose();
    this.panel = undefined;
    this.path = undefined;
  }
  async show(path: string, reviewed: boolean, focus?: Discussion) {
    const id = ++this.request;
    const diff = this.target?.diff;
    const file = diff?.changes.find((f) => f.path === path);
    const rows = this.rows.filter(
      (row) => row.path === path && row.line && !row.outdated,
    );
    if (!file || !diff || !rows.length) return false;
    const repo = new Repository(diff.root);
    const before = file.before ? await repo.blob(file.before) : "";
    const after =
      file.status === "D"
        ? ""
        : diff.mode === "Branch"
          ? await repo.blob(file.after)
          : (
              await v.workspace.openTextDocument(
                v.Uri.file(join(diff.root, path)),
              )
            ).getText();
    const cards = [];
    for (const left of [false, true]) {
      const side = rows.filter((row) => !!row.left === left);
      const first = side[0];
      if (!first?.head) continue;
      try {
        const commit = left
          ? await repo.mergeBase(first.base!, first.head)
          : first.head;
        const original = await repo.blob(
          await repo.fileId(commit, left ? file.oldPath : path),
        );
        for (const row of side) {
          const line = anchorLine(original, left ? before : after, row.line!);
          if (line) cards.push({ row, line, selected: row === focus });
        }
      } catch (error) {
        console.warn("Branchlight could not verify comment locations", error);
      }
    }
    if (id !== this.request) return true;
    if (focus && !cards.some((card) => card.selected)) {
      await this.read(focus);
      return true;
    }
    if (!cards.length) return false;
    const html = reviewPage({
      before,
      after,
      path,
      cards,
      base: diff.base,
      mode: diff.mode === "Branch" ? "HEAD" : "Working Tree",
      reviewed,
    });
    if (!html) return false;
    this.path = path;
    if (!this.panel) {
      const panel = v.window.createWebviewPanel(
        "branchlight.review",
        "Review",
        v.ViewColumn.Active,
        {
          enableScripts: true,
          localResourceRoots: [],
          retainContextWhenHidden: true,
        },
      );
      this.panel = panel;
      panel.onDidDispose(() => {
        if (this.panel === panel) {
          this.panel = undefined;
          this.path = undefined;
          this.onFocus();
        }
      });
      panel.onDidChangeViewState(() => this.onFocus());
      panel.webview.onDidReceiveMessage(async (message) => {
        if (!this.activePath || this.panel !== panel) return;
        if (message === "native")
          await this.showDiff(this.activePath, undefined, true);
        if (message === "review")
          await v.commands.executeCommand("branchlight.review");
      });
    }
    this.panel.title = basename(path) + " · Review";
    this.panel.webview.html = html;
    this.panel.reveal();
    this.onFocus();
    return true;
  }
}
