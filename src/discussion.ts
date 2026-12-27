import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gitEnvironment } from "./git";

const run = promisify(execFile);
type Author = { login: string };
type Message = {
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
  head?: string;
  base?: string;
  left?: boolean;
};
const fields = "author{login} body url createdAt";
const page = "pageInfo{hasNextPage endCursor}";
const githubFields = {
  comments: fields,
  reviews: fields + " state",
  reviewThreads:
    "id path line diffSide viewerCanReply viewerCanResolve viewerCanUnresolve isResolved isOutdated comments(first:50){" +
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
export function commentCounts(rows: Discussion[]) {
  const counts = new Map<string, number>();
  for (const row of rows)
    if (row.path)
      counts.set(row.path, (counts.get(row.path) ?? 0) + row.messages.length);
  return counts;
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
  async github(number: number) {
    const info: {
      id: string;
      headRefOid: string;
      baseRefOid: string;
      number: number;
    } = await this.gh(
      "pr",
      "view",
      String(number),
      "--json",
      "id,headRefOid,baseRefOid,number",
    );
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
        left: thread.diffSide === "LEFT",
        base: info.baseRefOid,
        head: info.headRefOid,
        resolved: thread.isResolved,
        outdated: thread.isOutdated,
      });
    }
    return { rows };
  }
  private async mutate(query: string, variables: Record<string, string>) {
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
