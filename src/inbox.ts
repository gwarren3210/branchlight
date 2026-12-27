import * as v from "vscode";
import { reviewPage, card, type Card } from "./reviewPage";
import { basename, join } from "node:path";
import {
  type ThreadAction,
  type Pull,
  type Anchor,
  commentable,
  CommentRange,
  commentCounts,
  anchorLine,
  DiscussionClient,
  type Discussion,
  type FileDiscussion,
} from "./discussion";
import { type Comparison, Repository } from "./git";

type Target = { diff: Comparison; pr?: number };
export class Inbox implements v.Disposable {
  private pull?: Pull;
  private patches = new Map<string, string>();
  private anchors = new Map<string, Anchor>();
  private page = 0;
  private rows: Discussion[] = [];
  private readonly busy = new Set<string>();
  private panel?: v.WebviewPanel;
  private generation = 0;
  private request = 0;
  private path?: string;
  commentState: "loading" | "ready" | "failed" = "ready";
  get activePath() {
    return this.panel?.active ? this.path : undefined;
  }
  updateReviewed(reviewed: boolean) {
    if (this.panel) void this.panel.webview.postMessage({ reviewed });
  }
  private target?: Target;
  constructor(
    private readonly counts: (
      counts: Map<string, FileDiscussion>,
      resolvedPath?: string,
    ) => void,
    private readonly showDiff: (
      path: string,
      focus?: Discussion,
    ) => Promise<void>,
    private readonly onFocus: () => void,
  ) {}
  dispose() {
    this.generation++;
    this.close();
  }
  async load(target?: Target) {
    const generation = ++this.generation;
    this.close();
    this.target = target;
    this.rows = [];
    this.pull = undefined;
    this.patches.clear();
    this.commentState = target?.pr ? "loading" : "ready";
    this.counts(new Map());
    if (!target?.pr) return;
    try {
      const { rows, info, patches } = await new DiscussionClient(
        target.diff.root,
      ).github(target.pr);
      if (generation !== this.generation) return;
      this.rows = rows;
      this.pull = info;
      this.patches = patches;
      this.commentState = "ready";
      this.counts(commentCounts(rows));
      if (this.activePath) await this.showDiff(this.activePath);
    } catch {
      if (generation !== this.generation) return;
      this.commentState = "failed";
      this.counts(new Map());
      void v.window.showWarningMessage(
        "Branchlight could not load PR comments. Check GitHub CLI access and refresh.",
      );
    }
  }
  private async create({
    page,
    key,
    start = key,
    body,
  }: {
    page: number;
    key: string;
    start?: string;
    body: string;
  }) {
    const pull = this.pull;
    const target = this.target;
    const anchor = CommentRange.from({ anchors: this.anchors, start, key });
    if (
      !pull ||
      !target ||
      page !== this.page ||
      typeof body !== "string" ||
      !body.trim() ||
      (key === "general" && start !== key) ||
      (key !== "general" && (!anchor || anchor.path !== this.activePath))
    )
      return;
    const lock = pull.id + ":" + this.activePath + ":" + key;
    if (this.busy.has(lock)) return;
    this.busy.add(lock);
    try {
      const row = await new DiscussionClient(target.diff.root).create(
        pull,
        body,
        anchor,
      );
      if (this.pull !== pull) return;
      this.rows.push(row);
      this.counts(commentCounts(this.rows));
      if (page === this.page)
        await this.panel?.webview.postMessage({
          created: key,
          html: card({ row, line: 0, selected: false }),
        });
    } catch (error) {
      if (page === this.page)
        await this.panel?.webview.postMessage({
          created: key,
          error:
            error instanceof Error && error.message === "PR changed"
              ? "PR changed. Refresh the comparison before posting."
              : "Unable to confirm. Check GitHub before retrying.",
        });
    } finally {
      this.busy.delete(lock);
    }
  }
  private async act(message: {
    id: string;
    action: string;
    body?: string;
    comment?: string;
    hasDraft?: boolean;
    page: number;
  }) {
    const { id, action, body } = message;
    const target = this.target;
    const row = this.rows.find(
      (row) =>
        (row.id ?? row.messages[0]?.id) === id &&
        (!row.path || row.path === this.activePath),
    );
    if (
      !row ||
      !target?.pr ||
      !id ||
      message.page !== this.page ||
      this.busy.has(id) ||
      ![
        "reply",
        "replyAndResolve",
        "resolve",
        "reopen",
        "edit",
        "delete",
      ].includes(action)
    )
      return;
    this.busy.add(id);
    try {
      const client = new DiscussionClient(target.diff.root);
      let warning: string | undefined;
      if (action === "replyAndResolve") {
        const result = await client.replyAndResolve({ row, body });
        if (result === "replyPosted")
          warning =
            "Reply posted. Resolution wasn’t confirmed. Refresh to check, or retry Resolve only.";
      } else if (action === "delete" || action === "edit") {
        if (!message.comment) throw new Error("Missing comment");
        await client.modify({ row, id: message.comment, action, body });
      } else await client.act(row, action as ThreadAction, body);
      if (!this.rows.includes(row)) return;
      if (!row.messages.length)
        this.rows = this.rows.filter((item) => item !== row);
      const resolvedPath =
        (action === "resolve" || action === "replyAndResolve") &&
        row.resolved &&
        !message.hasDraft &&
        this.request === message.page &&
        this.activePath === row.path
          ? row.path
          : undefined;
      this.counts(commentCounts(this.rows), resolvedPath);
      if (this.page !== message.page) return;
      const html = row.messages.length
        ? card({ row, line: 0, selected: false })
        : null;
      await this.panel?.webview.postMessage({
        id,
        html,
        warning,
        advance: !!resolvedPath,
      });
    } catch {
      if (this.rows.includes(row) && this.page === message.page)
        await this.panel?.webview.postMessage({
          id,
          error: "Could not confirm the update. Check GitHub before retrying.",
        });
    } finally {
      this.busy.delete(id);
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
    if (!file || !diff) return false;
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
    const rows = this.rows.filter(
      (row) => row.path === path && row.line && !row.outdated,
    );
    const cards: Card[] = [];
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
    const anchors = commentable(
      path,
      this.patches.get(path) ?? "",
      before,
      after,
    );
    const html = reviewPage({
      anchors,
      page: id,
      pr: this.pull?.state === "OPEN" ? this.pull.number : undefined,
      before,
      after,
      path,
      cards,
      general: this.rows.filter((row) => !row.path),
      unmapped: this.rows.filter(
        (row) => row.path === path && !cards.some((c) => c.row === row),
      ),
      base: diff.base,
      mode: diff.mode === "Branch" ? "HEAD" : "Working Tree",
      reviewed,
    });
    if (!html) return false;
    this.page = id;
    this.anchors = anchors;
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
        if (message?.action === "create") return this.create(message);
        if (message?.action) return this.act(message);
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
