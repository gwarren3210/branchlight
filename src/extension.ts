import type { Discussion } from "./discussion";
import { Inbox } from "./inbox";
import * as v from "vscode";
import { basename, join, relative } from "node:path";
import { Repository, type Change, type Comparison, type Mode } from "./git";
import { Explorer, counts, type Entry } from "./explorer";
import { Review } from "./review";

const cmd = v.commands.executeCommand;
const config = () => v.workspace.getConfiguration("branchlight");
type Session = {
  repo: Repository;
  diff: Comparison;
  review: Review;
  key: string;
  pr?: number;
  selected?: string;
  files?: string[];
};
type Input = v.Uri | Entry | undefined;

export function activate(ctx: v.ExtensionContext) {
  const use = <T extends v.Disposable>(value: T) => {
    ctx.subscriptions.push(value);
    return value;
  };
  const explorer = use(new Explorer());
  const inbox = use(
    new Inbox(
      (counts, resolvedPath) => {
        explorer.setComments(counts);
        if (!commentsOnly) return;
        const next =
          resolvedPath &&
          !explorer.hasUnresolved(resolvedPath) &&
          session?.selected === resolvedPath
            ? session.review.afterResolution({
                path: resolvedPath,
                visible: shown.filter(
                  (file) =>
                    file.path === resolvedPath ||
                    explorer.hasUnresolved(file.path),
                ),
              })
            : undefined;
        render();
        if (next)
          void open(next).catch(() =>
            v.window.showWarningMessage(
              "Branchlight could not open " + next.path,
            ),
          );
      },
      async (path, focus) => {
        const file = session?.diff.changes.find(
          (change) => change.path === path,
        );
        if (file) await open(file, focus);
      },
      updateReviewAction,
    ),
  );
  const tree = use(
    v.window.createTreeView("branchlight.changed", {
      treeDataProvider: explorer,
      showCollapseAll: false,
    }),
  );
  const mode = use(
    v.window.createStatusBarItem(
      "branchlight.mode",
      v.StatusBarAlignment.Left,
      91,
    ),
  );
  const layout = use(
    v.window.createStatusBarItem(
      "branchlight.files",
      v.StatusBarAlignment.Left,
      90,
    ),
  );
  const scheme = "branchlight";
  let session: Session | undefined;
  let loading = false;

  let commentsOnly = false;
  let hide = false;
  let generated = false;
  let manual: string | undefined;
  let shown: Change[] = [];
  const commands: Record<string, (arg?: Input) => unknown> = {
    show: () => cmd("branchlight.changed.focus"),
    toggle: () => (session ? stop() : start()),
    refresh: () => start(),
    comparison: chooseComparison,
    base: () => chooseBase(),
    files: () => switchView(),
    changedOnly: () => session?.files && switchView(),
    next: () => move(1),
    previous: () => move(-1),
    review: toggleReview,
    mark: (arg) => toggleReview(arg, true),
    unmark: (arg) => toggleReview(arg, false),
    open: (arg) => open(current(arg)),
    source: (arg) => {
      if (arg && !(arg instanceof v.Uri) && !arg.file && session)
        return cmd(
          "vscode.open",
          v.Uri.file(join(session.diff.root, arg.path)),
        );
      return source(current(arg));
    },
    pick: () => pick(),
    unresolved: () => {
      if (!session?.pr) return;
      commentsOnly = !commentsOnly;
      render();
    },
    hide: () => {
      hide = !hide;
      render();
    },
    generated: () => {
      generated = !generated;
      render();
    },
  };
  for (const [name, fn] of Object.entries(commands))
    use(
      v.commands.registerCommand("branchlight." + name, async (arg?: Input) => {
        try {
          if (
            !session &&
            !["show", "toggle", "base", "refresh", "comparison"].includes(name)
          ) {
            await start();
            if (!session) return;
          }
          await fn(arg);
        } catch (error) {
          void v.window.showErrorMessage(
            "Branchlight: " + String(error).slice(0, 320),
          );
        }
      }),
    );
  use(v.window.registerFileDecorationProvider(explorer));
  use(
    v.workspace.registerTextDocumentContentProvider(scheme, {
      async provideTextDocumentContent(uri) {
        const { root, oid } = JSON.parse(uri.query) as {
          root: string;
          oid: string;
        };
        if (!oid) return "";
        const folder = v.workspace.getWorkspaceFolder(v.Uri.file(root));
        if (!folder || !v.workspace.isTrusted)
          throw new Error("Open the worktree to view this comparison.");
        return new Repository(root).blob(oid);
      },
    }),
  );
  mode.name = "Branchlight review mode";
  mode.command = "branchlight.toggle";
  layout.name = "Branchlight file layout";
  layout.command = "branchlight.files";
  if (v.workspace.workspaceFolders?.length) mode.show();
  function onVisibilityChanged() {
    if (
      tree.visible &&
      !session &&
      !loading &&
      v.workspace.workspaceFolders?.length
    )
      void cmd("branchlight.refresh");
  }
  use(tree.onDidChangeVisibility(onVisibilityChanged));
  render();
  onVisibilityChanged();
  function updateReviewAction() {
    const tab = v.window.tabGroups.activeTabGroup.activeTab?.input;
    void cmd(
      "setContext",
      "branchlight.inDiff",
      !!inbox.activePath ||
        (tab instanceof v.TabInputTextDiff && tab.original.scheme === scheme),
    );
    const file = current();
    const state =
      file && (inbox.activePath || v.window.activeTextEditor)
        ? session?.review.reviewed.has(file.path)
          ? "reviewed"
          : "pending"
        : "none";
    void cmd("setContext", "branchlight.current", state);
  }
  use(v.window.onDidChangeActiveTextEditor(updateReviewAction));
  function render() {
    updateReviewAction();
    if (!session?.pr) commentsOnly = false;
    void cmd("setContext", "branchlight.hasPR", !!session?.pr);
    void cmd("setContext", "branchlight.commentsOnly", commentsOnly);
    void cmd(
      "setContext",
      "branchlight.all",
      !!session?.files && !commentsOnly,
    );
    void cmd("setContext", "branchlight.active", !!session);
    void cmd("setContext", "branchlight.loading", loading);
    if (!session) {
      tree.title = "Changes";
      tree.description = undefined;
      tree.message = loading ? "Comparing changes…" : undefined;
      mode.text = loading ? "$(sync~spin) Branchlight" : "$(git-branch) Review";
      mode.tooltip = "Start Branchlight review · Ctrl+Alt+R";
      layout.hide();
      explorer.reset();
      shown = [];
      return;
    }
    const { diff, review, pr } = session;
    const patterns = config().get<string[]>("generatedPatterns", []);
    const eligible = diff.changes.filter(
      (f) =>
        !generated ||
        !patterns.some(
          (pattern) =>
            v.languages.match({ scheme: "file", pattern }, {
              uri: v.Uri.file(join(diff.root, f.path)),
              languageId: "plaintext",
            } as v.TextDocument) > 0,
        ),
    );
    shown = eligible.filter(
      (f) =>
        (!hide || !review.reviewed.has(f.path)) &&
        (!commentsOnly || explorer.hasComments(f.path)),
    );
    const done = eligible.filter((f) => review.reviewed.has(f.path)).length;
    const total = eligible.length;
    mode.text =
      "$(git-pull-request) " +
      (pr ? "#" + pr : "Review") +
      "  " +
      done +
      "/" +
      total;
    mode.tooltip =
      diff.branch +
      " → " +
      diff.base +
      " · " +
      done +
      " reviewed · Click to end review";
    const all = !!session.files && !commentsOnly;
    tree.title = commentsOnly ? "Comments Only" : all ? "All Files" : "Changes";
    layout.text = commentsOnly
      ? "$(comment-discussion) Comments Only"
      : all
        ? "$(files) All files"
        : "$(list-tree) Changed only";
    layout.tooltip =
      (all ? "Show Changed Files Only" : "Show All Files") + " · Ctrl+Alt+F";
    layout.show();
    tree.description =
      (pr ? "#" + pr + " · " : "") +
      done +
      "/" +
      total +
      (total && done === total ? " ✓ Complete" : " reviewed");
    tree.message = [
      diff.mode + " · " + diff.branch + " → " + diff.base,
      !all && !shown.length ? emptyMessage(total) : "",
      hide ? "Reviewed hidden" : "",
      generated ? "Generated hidden" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    explorer.reset(
      diff.root,
      review,
      shown,
      all ? session.files : undefined,
      commentsOnly,
    );
  }
  function emptyMessage(total: number) {
    if (!commentsOnly) {
      if (total) return "All files reviewed.";
      return generated ? "No files match your filters." : "No changes.";
    }
    if (inbox.commentState === "loading") return "Loading threads…";
    if (inbox.commentState === "failed")
      return "Could not load threads. Refresh to retry.";
    return "No matching files with comments.";
  }
  async function repository() {
    if (session) return session.repo;
    const uri = v.window.activeTextEditor?.document.uri;
    const folders = v.workspace.workspaceFolders;
    const folder =
      (uri && v.workspace.getWorkspaceFolder(uri)) ??
      (folders?.length === 1
        ? folders[0]
        : await v.window.showWorkspaceFolderPick());
    if (!folder || folder.uri.scheme !== "file") return;
    return Repository.at(folder.uri.fsPath);
  }
  async function chooseComparison() {
    const options: { label: Mode; description: string }[] = [
      {
        label: "Working Tree",
        description: "Branch base to saved files, including untracked files",
      },
      { label: "Branch", description: "Branch base to HEAD · committed only" },
      {
        label: "Local Changes",
        description: "HEAD to saved files · uncommitted only",
      },
    ];
    const choice = await v.window.showQuickPick(
      options.map((option) => ({
        ...option,
        picked: option.label === session?.diff.mode,
      })),
      { title: "Branchlight · Compare changes" },
    );
    if (!choice) return;
    const selected = current()?.path;
    const wasDiff = v.window.tabGroups.activeTabGroup.activeTab?.input;
    await start(undefined, choice.label);
    if (
      selected &&
      (wasDiff instanceof v.TabInputWebview ||
        (wasDiff instanceof v.TabInputTextDiff &&
          wasDiff.original.scheme === scheme))
    ) {
      const file = session?.diff.changes.find(
        (change) => change.path === selected,
      );
      if (file) await open(file);
    }
  }
  async function start(
    existing?: Repository,
    comparison: Mode = session?.diff.mode ?? "Working Tree",
  ) {
    if (loading) return;
    const focus = !tree.visible;
    loading = true;
    render();
    try {
      const repo = existing ?? (await repository());
      if (!repo) return;
      const { branch } = await repo.identity();
      if (session && session.diff.branch !== branch) manual = undefined;
      const local = comparison === "Local Changes";
      const pr = config().get<boolean>("autoDetectPullRequest")
        ? await repo.pullRequest().catch(() => undefined)
        : undefined;
      if (!local && pr && !pr.base && !manual)
        throw new Error(
          "Fetch the PR base " +
            pr.baseRefName +
            " or run Choose Comparison Base.",
        );
      const base = local
        ? "HEAD"
        : (manual ??
          pr?.base ??
          (await repo.defaultBase()) ??
          (await v.window.showQuickPick(await repo.refs(), {
            title: "Compare against",
          })));
      if (!base) return;
      const diff = await repo.compare(base, comparison);
      const key =
        "review:" +
        JSON.stringify([
          diff.root,
          diff.branch,
          base,
          ...(comparison === "Branch" ? [] : [comparison]),
        ]);
      const files = session?.files ? await repo.files(diff.head) : undefined;
      const saved =
        session?.key === key
          ? Object.fromEntries(session.review.reviewed)
          : ctx.workspaceState.get<Record<string, string>>(key);
      const review = new Review(diff.changes, saved);
      if (saved && Object.keys(saved).length !== review.reviewed.size)
        void ctx.workspaceState.update(
          key,
          Object.fromEntries(review.reviewed),
        );
      const initial = !session;
      session = {
        repo,
        diff,
        review,
        key,
        pr: pr?.number,
        selected: session?.selected,
        files,
      };
      void inbox.load(session);
      if (initial && focus) {
        await cmd("branchlight.changed.focus");
        v.window.setStatusBarMessage(
          "Branchlight · " +
            diff.changes.length +
            " files against " +
            base +
            " · Ctrl+Alt+↓ to review",
          4500,
        );
      }
    } finally {
      loading = false;
      render();
    }
  }
  function stop() {
    session = undefined;
    void inbox.load();

    manual = undefined;
    hide = false;
    generated = false;
    render();
  }
  async function chooseBase() {
    const repo = await repository();
    if (!repo) return;
    const answer = await v.window.showQuickPick(
      ["Automatic (PR base)", ...(await repo.refs())],
      { title: "Branchlight · Compare against" },
    );
    if (!answer) return;
    manual = answer.startsWith("Automatic (") ? undefined : answer;
    await start(repo);
  }
  async function switchView() {
    const active = session;
    if (!active || loading) return;
    const files =
      active.files && !commentsOnly
        ? undefined
        : await active.repo.files(active.diff.head);
    if (active !== session) return;
    commentsOnly = false;
    active.files = files;
    render();
    if (!tree.visible) await cmd("branchlight.changed.focus");
    const selected = current()?.path ?? active.selected;
    if (selected) await reveal(selected, true);
  }
  function current(arg?: Input) {
    if (!session) return;
    if (arg && !(arg instanceof v.Uri)) return arg.file;
    if (!arg && inbox.activePath)
      return session.diff.changes.find((f) => f.path === inbox.activePath);
    const uri = arg ?? v.window.activeTextEditor?.document.uri;
    const path =
      uri?.scheme === "file"
        ? relative(session.diff.root, uri.fsPath)
        : uri?.scheme === scheme
          ? JSON.parse(uri.query).file
          : session.selected;
    return session.diff.changes.find((f) => f.path === path);
  }
  async function reveal(path: string, inPanel = tree.visible) {
    if (!session) return;
    if (inPanel) {
      const entry = explorer.find(path);
      if (entry) await tree.reveal(entry, { select: true, focus: false });
    } else if (explorer.find(path)?.file?.status !== "D") {
      await cmd(
        "revealInExplorer",
        v.Uri.file(join(session.diff.root, path)),
      ).then(undefined, () => undefined);
    }
  }
  async function open(file?: Change, focus?: Discussion) {
    if (!session) return;
    if (!file) return pick();
    const { root, base, mode: comparison } = session.diff;
    session.selected = file.path;
    await reveal(file.path);
    if (file.binary) {
      void v.window.showInformationMessage(
        "Binary or submodule · " + file.path,
      );
      return;
    }
    if (
      await inbox.show(file.path, session.review.reviewed.has(file.path), focus)
    )
      return;
    inbox.close();
    const side = (path: string, oid: string, side: string) =>
      v.Uri.from({
        scheme,
        path: "/" + path,
        query: JSON.stringify({ root, oid, file: file.path, side }),
      });
    await cmd(
      "vscode.diff",
      side(file.oldPath, file.before, "before"),
      comparison === "Branch" || file.status === "D"
        ? side(file.path, file.after, "after")
        : v.Uri.file(join(root, file.path)),
      basename(file.path) +
        " · " +
        base +
        (comparison === "Branch" ? " ↔ HEAD  " : " ↔ Working Tree  ") +
        counts(file),
      { preview: true, preserveFocus: false },
    );
  }
  async function source(file?: Change) {
    if (!session || !file) return;
    if (file.status === "D")
      return v.window.showInformationMessage("Deleted on this branch.");
    await v.window.showTextDocument(
      v.Uri.file(join(session.diff.root, file.path)),
      { preview: false },
    );
  }
  async function move(direction: number) {
    if (!session) return;
    const path = current()?.path ?? session.selected;
    const next = session.review.step({ path, visible: shown, direction });
    if (next) await open(next);
  }
  async function toggleReview(arg?: Input, desired?: boolean) {
    if (!session) return;
    const file = current(arg);
    if (!file)
      return v.window.showInformationMessage("Select a changed file first.");
    const { review, key } = session;
    if (review.reviewed.has(file.path) === desired) return;
    const marked = review.toggle(file);
    if (file.path === inbox.activePath) inbox.updateReviewed(marked);
    const next = marked
      ? review.step({ path: file.path, visible: shown, skipReviewed: true })
      : undefined;
    render();
    await ctx.workspaceState.update(key, Object.fromEntries(review.reviewed));
    if (next) await open(next);
  }
  async function pick() {
    const choice = await v.window.showQuickPick(
      shown.map((file) => ({
        label:
          (session?.review.reviewed.has(file.path) ? "$(check) " : "") +
          basename(file.path),
        description: file.path,
        detail: file.status + "  " + counts(file),
        file,
      })),
      { title: "Branchlight · Go to changed file", matchOnDescription: true },
    );
    if (choice) await open(choice.file);
  }
  let refreshing = false;
  async function refreshWorkingTree() {
    const active = session;
    if (!active || loading || refreshing || active.diff.mode === "Branch")
      return;
    refreshing = true;
    try {
      const diff = await active.repo.refresh(active.diff);
      if (active !== session || loading) return;
      if (
        diff.changes.length === active.diff.changes.length &&
        diff.changes.every((file, i) => {
          const old = active.diff.changes[i];
          return (
            file.path === old.path &&
            file.oldPath === old.oldPath &&
            file.version === old.version
          );
        })
      )
        return;
      const review = new Review(
        diff.changes,
        Object.fromEntries(active.review.reviewed),
      );
      const visible = inbox.activePath;
      const changed =
        visible &&
        active.diff.changes.find((f) => f.path === visible)?.version !==
          diff.changes.find((f) => f.path === visible)?.version;
      active.diff = diff;
      active.review = review;
      render();
      if (changed) {
        const file = diff.changes.find((f) => f.path === visible);
        if (file) await open(file);
        else inbox.close();
      }
      await ctx.workspaceState.update(
        active.key,
        Object.fromEntries(review.reviewed),
      );
    } catch (error) {
      console.warn("Branchlight refresh", error);
    } finally {
      refreshing = false;
    }
  }
  use(
    v.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      if (
        !session ||
        session.diff.mode === "Branch" ||
        !contentChanges.length ||
        document.uri.scheme !== "file"
      )
        return;
      const path = relative(session.diff.root, document.uri.fsPath);
      if (!session.review.reviewed.delete(path)) return;
      render();
      void ctx.workspaceState.update(
        session.key,
        Object.fromEntries(session.review.reviewed),
      );
    }),
  );
  let pending: ReturnType<typeof setTimeout> | undefined;
  function scheduleRefresh() {
    if (!session || session.diff.mode === "Branch") return;
    clearTimeout(pending);
    pending = setTimeout(refreshWorkingTree, 250);
  }
  use(v.workspace.onDidSaveTextDocument(scheduleRefresh));
  use(v.workspace.onDidCreateFiles(scheduleRefresh));
  use(v.workspace.onDidRenameFiles(scheduleRefresh));
  use(v.workspace.onDidDeleteFiles(scheduleRefresh));
  use({ dispose: () => clearTimeout(pending) });
  const timer = setInterval(async () => {
    const active = session;
    if (!active || loading || !v.window.state.focused) return;
    try {
      const stamp = await active.repo.stamp(active.diff.base);
      if (
        active === session &&
        stamp !== [active.diff.head, active.diff.target].join("\n")
      )
        await start();
      else await refreshWorkingTree();
    } catch {
      if (session === active) {
        stop();
        void v.window.showWarningMessage(
          "Branchlight stopped. Refresh the branch or choose a new base.",
        );
      }
    }
  }, 5000);
  use({ dispose: () => clearInterval(timer) });
}
