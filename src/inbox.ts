import * as v from "vscode";
import { basename } from "node:path";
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
  private readonly controller = v.comments.createCommentController(
    "branchlight",
    "Branchlight",
  );
  private threads: v.CommentThread[] = [];
  private generation = 0;
  private inlineGeneration = 0;
  private pending?: ReturnType<typeof setTimeout>;
  private readonly refreshInline = () => {
    clearTimeout(this.pending);
    this.pending = setTimeout(() => void this.inline(), 180);
  };
  private target?: Target;
  private readonly subscriptions: v.Disposable[] = [];
  private readonly documents = new Map<string, string>();
  constructor(
    private readonly ctx: v.ExtensionContext,
    private readonly showDiff: (path: string) => Promise<void>,
  ) {
    const command = v.commands.registerCommand;
    this.subscriptions.push(
      this.view,
      this.events,
      this.controller,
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
      command("branchlight.locate", async (row: Discussion) => {
        await this.showDiff(row.path!);
        if (!(await this.inline(row))) await this.read(row);
      }),
      v.window.onDidChangeActiveTextEditor(this.refreshInline),
      v.window.tabGroups.onDidChangeTabs(this.refreshInline),
      v.workspace.onDidChangeTextDocument((e) => {
        if (
          e.contentChanges.length &&
          e.document === v.window.activeTextEditor?.document
        )
          this.refreshInline();
      }),
    );
  }
  dispose() {
    this.generation++;
    this.clearThreads();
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
    this.clearThreads();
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
      await this.inline();
    } catch {
      if (generation === this.generation)
        this.view.message =
          "Could not load discussions. Check GitHub CLI access and refresh.";
    }
  }
  private clearThreads() {
    clearTimeout(this.pending);
    this.inlineGeneration++;
    for (const thread of this.threads) thread.dispose();
    this.threads = [];
  }
  private async inline(expand?: Discussion) {
    this.clearThreads();
    const generation = this.inlineGeneration;
    const diff = this.target?.diff;
    const tab = v.window.tabGroups.activeTabGroup.activeTab?.input;
    if (
      !diff ||
      !this.rows.length ||
      !(tab instanceof v.TabInputTextDiff) ||
      tab.original.scheme !== "branchlight"
    )
      return false;
    const side = JSON.parse(tab.original.query);
    if (side.root !== diff.root) return false;
    const file = diff.changes.find((f) => f.path === side.file);
    if (!file) return false;
    const matches = this.rows.filter(
      (row) => row.path === file.path && row.line && !row.outdated,
    );
    const repo = new Repository(diff.root);
    let located = false;
    for (const left of [false, true]) {
      const rows = matches.filter((row) => !!row.left === left);
      const first = rows[0];
      if (!first?.head) continue;
      const uri = left ? tab.original : tab.modified;
      try {
        const revision = left
          ? await repo.mergeBase(first.base!, first.head)
          : first.head;
        const oid = await repo.fileId(
          revision,
          left ? file.oldPath : file.path,
        );
        const doc = await v.workspace.openTextDocument(uri);
        const original = await repo.blob(oid);
        if (generation !== this.inlineGeneration) return false;
        const current = doc.getText();
        for (const row of rows) {
          const line = anchorLine(original, current, row.line!);
          if (!line || line > doc.lineCount) continue;
          const range = doc.lineAt(line - 1).range;
          const thread = this.controller.createCommentThread(
            uri,
            range,
            row.messages.map((message) => {
              const body = new v.MarkdownString(
                message.body
                  .replace(/<!--[\s\S]*?-->/g, "")
                  .replace(/!\[/g, "["),
              );
              body.isTrusted = false;
              body.appendMarkdown(
                "\n\n[Open original](" +
                  encodeURI(message.url).replace(/\)/g, "%29") +
                  ")",
              );
              return {
                body,
                mode: v.CommentMode.Preview,
                author: { name: message.author?.login ?? "Unknown" },
                timestamp: new Date(message.createdAt),
              };
            }),
          );
          thread.canReply = false;
          thread.label = row.source;
          thread.state = row.resolved
            ? v.CommentThreadState.Resolved
            : v.CommentThreadState.Unresolved;
          thread.collapsibleState =
            row.resolved && row !== expand
              ? v.CommentThreadCollapsibleState.Collapsed
              : v.CommentThreadCollapsibleState.Expanded;
          this.threads.push(thread);
          if (row === expand) {
            located = true;
            v.window.visibleTextEditors
              .find((editor) => editor.document === doc)
              ?.revealRange(range, v.TextEditorRevealType.InCenter);
          }
        }
      } catch (error) {
        console.warn("Branchlight could not verify comment locations", error);
      }
    }
    return located;
  }
}
