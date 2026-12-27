import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gitEnvironment } from "./git";

const run = promisify(execFile);
type Author = { login: string };
type Message = {
  id?: string;
  viewerDidAuthor?: boolean;
  viewerCanUpdate?: boolean;
  viewerCanDelete?: boolean;
  body: string;
  url: string;
  createdAt: string;
  author: Author | null;
};
type Page<T> = {
  nodes: T[];
  pageInfo: { hasNextPage: boolean; endCursor?: string };
};
type RemoteThread = {
  id: string;
  path: string;
  line: number | null;
  diffSide: string;
  startLine: number | null;
  startDiffSide: string | null;
  viewerCanReply: boolean;
  viewerCanResolve: boolean;
  viewerCanUnresolve: boolean;
  isResolved: boolean;
  isOutdated: boolean;
  comments: Page<Message>;
};
export type Discussion = {
  source: string;
  id?: string;
  canReply?: boolean;
  canResolve?: boolean;
  canReopen?: boolean;
  messages: Message[];
  resolved?: boolean;
  outdated?: boolean;
  path?: string;
  line?: number;
  startLine?: number;
  head?: string;
  base?: string;
  left?: boolean;
};
const content = "author{login} body url createdAt";
const fields = content + " id viewerDidAuthor viewerCanUpdate viewerCanDelete";
const page = "pageInfo{hasNextPage endCursor}";
const githubFields = {
  comments: fields,
  reviews: content + " state",
  reviewThreads:
    "id path line diffSide startLine startDiffSide viewerCanReply viewerCanResolve viewerCanUnresolve isResolved isOutdated comments(first:50){" +
    page +
    " nodes{" +
    fields +
    "}}",
};
export function source(author?: Author | null) {
  const login = author?.login.replace(/\[bot\]$/, "").toLowerCase();
  if (login === "claude" || login === "claude-code") return "Claude";
  if (login === "linear-code" || login === "linear") return "Linear";
  return "GitHub";
}
export type ThreadAction = "reply" | "resolve" | "reopen";
export type FileDiscussion = {
  open: number;
  resolved: number;
};
export function commentCounts(rows: Discussion[]) {
  const counts = new Map<string, FileDiscussion>();
  for (const row of rows) {
    if (!row.path || !row.messages.length) continue;
    const stats = counts.get(row.path) ?? { open: 0, resolved: 0 };
    if (row.resolved) stats.resolved++;
    else stats.open++;
    counts.set(row.path, stats);
  }
  return counts;
}
export type Pull = {
  id: string;
  headRefOid: string;
  baseRefOid: string;
  number: number;
  state: string;
  url: string;
};
export type Anchor = {
  path: string;
  line: number;
  side: "LEFT" | "RIGHT";
  startLine?: number;
  startSide?: "LEFT" | "RIGHT";
};
export class CommentRange {
  static from({
    anchors,
    start,
    key,
  }: {
    anchors: ReadonlyMap<string, Anchor>;
    start: string;
    key: string;
  }) {
    const first = anchors.get(start),
      last = anchors.get(key);
    if (!first || !last || first.side !== last.side || first.path !== last.path)
      return;
    if (first.line === last.line) return last;
    const [a, b] = first.line < last.line ? [first, last] : [last, first];
    for (let n = a.line + 1; n < b.line; n++) {
      if (anchors.get(a.side + n)?.path !== a.path) return;
    }
    return { ...b, startLine: a.line, startSide: a.side };
  }
}
export function commentable(
  path: string,
  patch: string,
  before: string,
  after: string,
) {
  const anchors = new Map<string, Anchor>();
  const original = before.split(/\r?\n/),
    current = after.split(/\r?\n/);
  let old = 0,
    next = 0;
  for (const part of patch.split(/\r?\n/)) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(part);
    if (hunk) {
      old = Number(hunk[1]);
      next = Number(hunk[2]);
      continue;
    }
    if (!/^[ +\-]/.test(part)) continue;
    const left = part[0] === "-";
    const line = left ? old : next;
    const side = left ? "LEFT" : "RIGHT";
    if (line > 0 && (left ? original : current)[line - 1] === part.slice(1))
      anchors.set(side + line, { path, line, side });
    if (!left) next++;
    if (part[0] !== "+") old++;
  }
  return anchors;
}
export class DiscussionClient {
  constructor(private readonly root: string) {}
  private async gh(...args: string[]) {
    const { stdout } = await run("gh", args, {
      cwd: this.root,
      env: gitEnvironment(),
      timeout: 30000,
      maxBuffer: 32 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  }
  private pull(number: number): Promise<Pull> {
    return this.gh(
      "pr",
      "view",
      String(number),
      "--json",
      "id,headRefOid,baseRefOid,number,state,url",
    );
  }
  async github(number: number) {
    const info = await this.pull(number);
    const patches = new Map<string, string>();
    const repo = new URL(info.url).pathname.match(
      /^\/([\w.-]+\/[\w.-]+)\/pull\/\d+$/,
    )?.[1];
    const files =
      repo && info.state === "OPEN"
        ? this.gh(
            "api",
            "--paginate",
            "--slurp",
            "repos/" + repo + "/pulls/" + info.number + "/files?per_page=100",
          ).catch(() => [])
        : Promise.resolve([]);
    const fetchPages = async <T>(
      key: keyof typeof githubFields,
    ): Promise<T[]> => {
      const query =
        "query($id:ID!,$endCursor:String){node(id:$id){... on PullRequest{" +
        key +
        "(first:50,after:$endCursor){" +
        page +
        " nodes{" +
        githubFields[key] +
        "}}}}}";
      const items: T[] = [];
      let cursor: string | undefined;
      do {
        const result = await this.gh(
          "api",
          "graphql",
          "-f",
          "query=" + query,
          "-f",
          "id=" + info.id,
          ...(cursor ? ["-f", "endCursor=" + cursor] : []),
        );
        const part: Page<T> = result.data.node[key];
        items.push(...part.nodes);
        cursor = part.pageInfo.hasNextPage
          ? part.pageInfo.endCursor
          : undefined;
      } while (cursor);
      return items;
    };
    const [comments, reviews, threads] = await Promise.all([
      fetchPages<Message>("comments"),
      fetchPages<Message & { state: string }>("reviews"),
      fetchPages<RemoteThread>("reviewThreads"),
    ]);
    const rows: Discussion[] = [];
    for (const review of reviews) {
      if (
        !review.body.trim() &&
        ["APPROVED", "CHANGES_REQUESTED"].includes(review.state)
      )
        review.body =
          review.state === "APPROVED" ? "Approved" : "Changes requested";
    }
    for (const message of [...comments, ...reviews]) {
      if (!message.body.trim()) continue;
      rows.push({ source: source(message.author), messages: [message] });
    }
    for (const thread of threads) {
      let batch = thread.comments;
      const messages = [...batch.nodes];
      while (batch.pageInfo.hasNextPage) {
        const query =
          "query($id:ID!,$cursor:String){node(id:$id){... on PullRequestReviewThread{comments(first:100,after:$cursor){" +
          page +
          " nodes{" +
          fields +
          "}}}}}";
        const result = await this.gh(
          "api",
          "graphql",
          "-f",
          "query=" + query,
          "-f",
          "id=" + thread.id,
          "-f",
          "cursor=" + batch.pageInfo.endCursor,
        );
        batch = result.data.node.comments;
        messages.push(...batch.nodes);
      }
      if (!messages.length) continue;
      rows.push({
        source: source(messages[0].author),
        id: thread.id,
        canReply: thread.viewerCanReply,
        canResolve: thread.viewerCanResolve,
        canReopen: thread.viewerCanUnresolve,
        messages,
        path: thread.path,
        line: thread.line ?? undefined,
        startLine:
          thread.startDiffSide === thread.diffSide
            ? (thread.startLine ?? undefined)
            : undefined,
        left: thread.diffSide === "LEFT",
        base: info.baseRefOid,
        head: info.headRefOid,
        resolved: thread.isResolved,
        outdated: thread.isOutdated,
      });
    }
    for (const file of (await files).flat())
      if (file.patch) patches.set(file.filename, file.patch);
    return { rows, info, patches };
  }
  private async mutate(query: string, variables: Record<string, unknown>) {
    const pending = run("gh", ["api", "graphql", "--input", "-"], {
      cwd: this.root,
      env: gitEnvironment(),
      timeout: 30000,
    });
    pending.child.stdin
      ?.on("error", () => {})
      .end(JSON.stringify({ query, variables }));
    const result = JSON.parse((await pending).stdout);
    if (result.errors || !result.data?.result)
      throw new Error("GitHub action failed");
    return result.data.result;
  }
  async create(pull: Pull, body: string, anchor?: Anchor): Promise<Discussion> {
    if (!body.trim()) throw new Error("Empty comment");
    const current = await this.pull(pull.number);
    if (
      current.id !== pull.id ||
      current.state !== "OPEN" ||
      current.headRefOid !== pull.headRefOid ||
      current.baseRefOid !== pull.baseRefOid
    )
      throw new Error("PR changed");
    if (!anchor) {
      const result = await this.mutate(
        "mutation($id:ID!,$body:String!){result:addComment(input:{subjectId:$id,body:$body}){commentEdge{node{" +
          fields +
          "}}}}",
        { id: pull.id, body },
      );
      const message = result.commentEdge?.node;
      if (!message?.url) throw new Error("Comment not confirmed");
      return { source: source(message.author), messages: [message] };
    }
    const result = await this.mutate(
      "mutation($input:AddPullRequestReviewThreadInput!){result:addPullRequestReviewThread(input:$input){thread{id viewerCanReply viewerCanResolve comments(first:1){nodes{" +
        fields +
        "}}}}}",
      { input: { pullRequestId: pull.id, body, ...anchor } },
    );
    const thread = result.thread;
    if (!thread?.id || !thread.comments?.nodes[0]?.url)
      throw new Error("Thread not confirmed");
    return {
      id: thread.id,
      source: source(thread.comments.nodes[0].author),
      messages: thread.comments.nodes,
      path: anchor.path,
      line: anchor.line,
      startLine: anchor.startLine,
      left: anchor.side === "LEFT",
      base: pull.baseRefOid,
      head: pull.headRefOid,
      canReply: thread.viewerCanReply,
      canResolve: thread.viewerCanResolve,
      resolved: false,
    };
  }
  async modify({
    row,
    id,
    action,
    body,
  }: {
    row: Discussion;
    id: string;
    action: "edit" | "delete";
    body?: string;
  }) {
    const message = row.messages.find((m) => m.id === id);
    if (!id || !message?.viewerDidAuthor) throw new Error("Not your comment");
    const kind = row.id ? "PullRequestReviewComment" : "IssueComment";
    if (action === "delete") {
      if (!message.viewerCanDelete) throw new Error("Cannot delete");
      const result = await this.mutate(
        "mutation($id:ID!){result:delete" +
          kind +
          "(input:{id:$id,clientMutationId:$id}){clientMutationId}}",
        { id },
      );
      if (result.clientMutationId !== id)
        throw new Error("Deletion not confirmed");
      row.messages = row.messages.filter((m) => m !== message);
      return;
    }
    if (action !== "edit" || !message.viewerCanUpdate || !body?.trim())
      throw new Error("Cannot edit");
    const field = row.id ? "pullRequestReviewComment" : "issueComment";
    const idField = row.id ? "pullRequestReviewCommentId" : "id";
    const result = await this.mutate(
      "mutation($id:ID!,$body:String!){result:update" +
        kind +
        "(input:{" +
        idField +
        ":$id,body:$body}){updated:" +
        field +
        "{" +
        fields +
        "}}}",
      { id, body },
    );
    if (result.updated?.id !== id) throw new Error("Edit not confirmed");
    Object.assign(message, result.updated);
  }
  async replyAndResolve({ row, body }: { row: Discussion; body?: string }) {
    if (!row.canResolve || row.resolved) throw new Error("Cannot resolve");
    await this.act(row, "reply", body);
    try {
      await this.act(row, "resolve");
      return "resolved" as const;
    } catch {
      return "replyPosted" as const;
    }
  }
  async act(row: Discussion, action: ThreadAction, body?: string) {
    const id = row.id;
    if (!id) throw new Error("Missing thread");
    if (action === "reply") {
      if (!body?.trim() || !row.canReply) throw new Error("Cannot reply");
      const result = await this.mutate(
        "mutation($id:ID!,$body:String!){result:addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{" +
          fields +
          "}}}",
        { id, body },
      );
      if (!result.comment?.url) throw new Error("Reply not confirmed");
      row.messages.push(result.comment);
      return;
    }
    const resolve = action === "resolve";
    if (
      resolve
        ? !row.canResolve || row.resolved
        : action !== "reopen" || !row.canReopen || !row.resolved
    )
      throw new Error("Action unavailable");
    const mutation = resolve ? "resolveReviewThread" : "unresolveReviewThread";
    const { thread } = await this.mutate(
      "mutation($id:ID!){result:" +
        mutation +
        "(input:{threadId:$id}){thread{id isResolved viewerCanResolve viewerCanUnresolve viewerCanReply}}}",
      { id },
    );
    if (thread?.id !== id || thread.isResolved !== resolve)
      throw new Error("Update not confirmed");
    row.resolved = thread.isResolved;
    row.canReply = thread.viewerCanReply;
    row.canResolve = thread.viewerCanResolve;
    row.canReopen = thread.viewerCanUnresolve;
  }
}

export function anchorLine(original: string, current: string, line: number) {
  const before = original.split(/\r?\n/);
  const after = current.split(/\r?\n/);
  const index = line - 1;
  if (index < 0 || index >= before.length) return;
  if (original === current) return line;
  for (let radius = 3; radius >= 0; radius--) {
    const start = Math.max(0, index - radius);
    const snippet = before.slice(start, index + radius + 1);
    if (!snippet.some((text) => /[\p{L}\p{N}]/u.test(text))) continue;
    const find = (lines: string[]) => {
      let found: number | undefined;
      for (let i = 0; i <= lines.length - snippet.length; i++) {
        if (
          lines[i] !== snippet[0] ||
          !snippet.every((text, j) => lines[i + j] === text)
        )
          continue;
        if (found !== undefined) return;
        found = i;
      }
      return found;
    };
    if (find(before) !== start) return;
    const match = find(after);
    if (match !== undefined) return match + line - start;
  }
}
