import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
export type Change = {
  path: string;
  oldPath: string;
  status: string;
  added: number;
  removed: number;
  binary: boolean;
  before: string;
  after: string;
  version: string;
};
export type Comparison = {
  root: string;
  branch: string;
  head: string;
  target: string;
  base: string;
  ancestor: string;
  changes: Change[];
};

function gitEnvironment() {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GH_PROMPT_DISABLED: "1",
  };
  const count = Number(env.GIT_CONFIG_COUNT);
  if (Number.isSafeInteger(count) && count > 0) {
    let retained = 0;
    for (let i = 0; i < count; i++) {
      const key = env["GIT_CONFIG_KEY_" + i];
      const value = env["GIT_CONFIG_VALUE_" + i];
      if (key === undefined || value === undefined) continue;
      env["GIT_CONFIG_KEY_" + retained] = key;
      env["GIT_CONFIG_VALUE_" + retained] = value;
      retained++;
    }
    env.GIT_CONFIG_COUNT = String(retained);
  }
  return env;
}

export class Repository {
  constructor(readonly root: string) {}
  private async git(...args: string[]) {
    const { stdout } = await run("git", ["--no-optional-locks", ...args], {
      cwd: this.root,
      maxBuffer: 32 * 1024 * 1024,
      timeout: 20000,
      env: gitEnvironment(),
    });
    return stdout;
  }
  static async at(folder: string) {
    const repo = new Repository(folder);
    return new Repository(
      (await repo.git("rev-parse", "--show-toplevel")).trimEnd(),
    );
  }
  async files(head: string) {
    if (!/^[a-f0-9]{40,64}$/.test(head)) throw new Error("Invalid commit");
    return (await this.git("ls-tree", "-r", "--name-only", "-z", head))
      .split("\0")
      .filter(Boolean);
  }
  async refs() {
    return (
      await this.git(
        "for-each-ref",
        "--format=%(refname:short)",
        "refs/heads",
        "refs/remotes",
      )
    )
      .trim()
      .split("\n")
      .filter(Boolean);
  }
  async identity() {
    const head = (await this.git("rev-parse", "HEAD")).trim();
    const branch =
      (await this.git("branch", "--show-current")).trim() || head.slice(0, 8);
    return { head, branch };
  }
  async defaultBase() {
    const remote = (
      await this.git(
        "symbolic-ref",
        "--short",
        "refs/remotes/origin/HEAD",
      ).catch(() => "")
    ).trim();
    if (remote) return remote;
    const refs = await this.refs();
    return ["origin/main", "main", "origin/master", "master"].find((ref) =>
      refs.includes(ref),
    );
  }
  async pullRequest() {
    const { stdout } = await run(
      "gh",
      ["pr", "view", "--json", "number,baseRefName,title"],
      {
        cwd: this.root,
        timeout: 6000,
        env: gitEnvironment(),
      },
    );
    const pr = JSON.parse(stdout) as {
      number: number;
      baseRefName: string;
      title: string;
    };
    const refs = await this.refs();
    return {
      ...pr,
      base: ["origin/" + pr.baseRefName, pr.baseRefName].find((ref) =>
        refs.includes(ref),
      ),
    };
  }
  async blob(id: string) {
    if (!/^[0-9a-f]{40,64}$/.test(id)) throw new Error("Invalid Git object");
    return this.git("cat-file", "blob", id);
  }
  async stamp(base: string) {
    return (
      await this.git(
        "rev-parse",
        "--revs-only",
        "--end-of-options",
        "HEAD",
        base + "^{commit}",
      )
    ).trim();
  }
  async compare(base: string): Promise<Comparison> {
    const { head, branch } = await this.identity();
    const target = (
      await this.git(
        "rev-parse",
        "--verify",
        "--end-of-options",
        base + "^{commit}",
      )
    ).trim();
    const ancestor = (await this.git("merge-base", target, head)).trim();
    const raw = await this.git(
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "-M",
      "--raw",
      "--no-abbrev",
      "--numstat",
      "-z",
      ancestor,
      head,
      "--",
    );
    const changes = Repository.parse(raw);
    changes.sort((a, b) => a.path.localeCompare(b.path));
    return { root: this.root, head, target, branch, base, ancestor, changes };
  }
  private static parse(raw: string) {
    const tokens = raw.split("\0");
    const entries = new Map<string, Change>();
    let i = 0;
    while (tokens[i]?.startsWith(":")) {
      const header = tokens[i++];
      const [mode, nextMode, from, to, kind] = header.slice(1).split(" ");
      const oldPath = tokens[i++];
      const path = /^[RC]/.test(kind) ? tokens[i++] : oldPath;
      const before = /^0+$/.test(from) ? "" : from;
      const after = /^0+$/.test(to) ? "" : to;
      entries.set(path, {
        path,
        oldPath,
        status: kind[0],
        before,
        after,
        version: header,
        binary: mode === "160000" || nextMode === "160000",
        added: 0,
        removed: 0,
      });
    }
    while (tokens[i]) {
      const match = /^([^\t]+)\t([^\t]+)\t([\s\S]*)$/.exec(tokens[i++]);
      if (!match) throw new Error("Unable to parse Git line counts");
      const [, added, removed, file] = match;
      if (!file) i++;
      const item = entries.get(file || tokens[i++]);
      if (!item) throw new Error("Missing Git change");
      item.binary ||= added === "-";
      item.added = Number(added) || 0;
      item.removed = Number(removed) || 0;
    }
    return [...entries.values()];
  }
}
