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
  isResolved: boolean;
  isOutdated: boolean;
  comments: Page<Message>;
};
type IssueComment = {
  id: string;
  parentId?: string;
  body: string;
  url: string;
  createdAt: string;
  resolvedAt?: string;
  user?: { displayName: string };
};
export type Discussion = {
  source: string;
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
    "id path line diffSide isResolved isOutdated comments(first:50){" +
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
export function issueKeys(text: string) {
  return [...new Set(text.match(/\b[A-Z][A-Z0-9]{0,12}-\d+\b/g) ?? [])].slice(
    0,
    12,
  );
}
export function groupIssue(key: string, rows: IssueComment[]): Discussion[] {
  const groups = new Map<string, IssueComment[]>();
  for (const row of rows) {
    const id = row.parentId ?? row.id;
    const items = groups.get(id) ?? [];
    items.push(row);
    groups.set(id, items);
  }
  return [...groups.values()].map((items) => {
    items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return {
      source: "Linear · " + key,
      resolved: !!items[0].resolvedAt,
      messages: items.map((item) => ({
        ...item,
        author: { login: item.user?.displayName ?? "Linear" },
      })),
    };
  });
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
      title: string;
      body: string;
      headRefName: string;
      headRefOid: string;
      baseRefOid: string;
      number: number;
    } = await this.gh(
      "pr",
      "view",
      String(number),
      "--json",
      "id,title,body,headRefName,headRefOid,baseRefOid,number",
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
    const keys = issueKeys(
      [
        info.headRefName,
        info.title,
        info.body,
        ...comments
          .filter((c) => source(c.author) === "Linear")
          .map((c) => c.body),
      ].join(" "),
    );
    return { rows, keys };
  }
  async linear(key: string, token: string) {
    const rows: IssueComment[] = [];
    let cursor: string | undefined;
    do {
      const response = await fetch("https://api.linear.app/graphql", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/json", Authorization: token },
        body: JSON.stringify({
          query:
            "query($key:String!,$cursor:String){issue(id:$key){comments(first:100,after:$cursor){" +
            page +
            " nodes{id parentId body url createdAt resolvedAt user{displayName}}}}}",
          variables: { key, cursor },
        }),
      });
      if (!response.ok) throw new Error("Linear request failed");
      const result = (await response.json()) as {
        errors?: unknown;
        data: { issue: { comments: Page<IssueComment> } };
      };
      if (result.errors) throw new Error("Linear issue unavailable");
      const batch = result.data.issue.comments;
      rows.push(...batch.nodes);
      cursor = batch.pageInfo.hasNextPage
        ? batch.pageInfo.endCursor
        : undefined;
    } while (cursor);
    return groupIssue(key, rows);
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
