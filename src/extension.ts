import * as v from "vscode";
import { basename, join, relative } from "node:path";
import { Repository, type Change, type Comparison } from "./git";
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

  let hide = false;
  let generated = false;
  let manual: string | undefined;
  let shown: Change[] = [];
  const commands: Record<string, (arg?: Input) => unknown> = {
    show: () => cmd("branchlight.changed.focus"),
    toggle: () => (session ? stop() : start()),
    refresh: () => start(),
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
          if (name === "show") return await fn(arg);
          if (!session && name !== "toggle" && name !== "base") await start();
          if (session || name === "toggle" || name === "base") await fn(arg);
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
    const file = current(v.window.activeTextEditor?.document.uri);
    const state =
      file && v.window.activeTextEditor
        ? session?.review.reviewed.has(file.path)
          ? "reviewed"
          : "pending"
        : "none";
    void cmd("setContext", "branchlight.current", state);
  }
  use(v.window.onDidChangeActiveTextEditor(updateReviewAction));
  function render() {
    updateReviewAction();
    void cmd("setContext", "branchlight.all", !!session?.files);
    void cmd("setContext", "branchlight.active", !!session);
    void cmd("setContext", "branchlight.loading", loading);
    if (!session) {
      tree.title = "Changes";
      tree.description = undefined;
      tree.message = loading ? "Comparing committed changes…" : undefined;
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
    shown = eligible.filter((f) => !hide || !review.reviewed.has(f.path));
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
    const all = !!session.files;
    tree.title = all ? "All Files" : "Changes";
    layout.text = all ? "$(files) All files" : "$(list-tree) Changed only";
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
      diff.branch + " → " + diff.base,
      !all && !shown.length
        ? total
          ? "All files reviewed."
          : generated
            ? "No files match your filters."
            : "No committed changes."
        : "",
      hide ? "Reviewed hidden" : "",
      generated ? "Generated hidden" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    explorer.reset(diff.root, review, shown, session.files);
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
  async function start(existing?: Repository) {
    if (loading) return;
    const focus = !tree.visible;
    loading = true;
    render();
    try {
      const repo = existing ?? (await repository());
      if (!repo) return;
      const { branch } = await repo.identity();
      if (session && session.diff.branch !== branch) manual = undefined;
      const pr = config().get<boolean>("autoDetectPullRequest")
        ? await repo.pullRequest().catch(() => undefined)
        : undefined;
      if (pr && !pr.base && !manual)
        throw new Error(
          "Fetch the PR base " +
            pr.baseRefName +
            " or run Choose Comparison Base.",
        );
      const base =
        manual ??
        pr?.base ??
        (await repo.defaultBase()) ??
        (await v.window.showQuickPick(await repo.refs(), {
          title: "Compare against",
        }));
      if (!base) return;
      const diff = await repo.compare(base);
      const key = "review:" + JSON.stringify([diff.root, diff.branch, base]);
      const review = new Review(
        diff.changes,
        ctx.workspaceState.get<Record<string, string>>(key),
      );
      const initial = !session;
      session = {
        repo,
        diff,
        review,
        key,
        pr: pr?.number,
        selected: session?.selected,
        files: session?.files ? await repo.files(diff.head) : undefined,
      };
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
    const files = active.files
      ? undefined
      : await active.repo.files(active.diff.head);
    if (active !== session) return;
    active.files = files;
    render();
    if (!tree.visible) await cmd("branchlight.changed.focus");
    const selected = current()?.path ?? active.selected;
    if (selected) await reveal(selected, true);
  }
  function current(arg?: Input) {
    if (!session) return;
    if (arg && !(arg instanceof v.Uri)) return arg.file;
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
  async function open(file?: Change) {
    if (!session) return;
    if (!file) return pick();
    const { root, base } = session.diff;
    session.selected = file.path;
    await reveal(file.path);
    if (file.binary) {
      void v.window.showInformationMessage(
        "Binary or submodule · " + file.path,
      );
      return;
    }
    const side = (path: string, oid: string, side: string) =>
      v.Uri.from({
        scheme,
        path: "/" + path,
        query: JSON.stringify({ root, oid, file: file.path, side }),
      });
    await cmd(
      "vscode.diff",
      side(file.oldPath, file.before, "before"),
      side(file.path, file.after, "after"),
      basename(file.path) + " · " + base + " ↔ HEAD  " + counts(file),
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
