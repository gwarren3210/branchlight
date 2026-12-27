const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  mkdtempSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  rmSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { execFileSync } = require("node:child_process");
const { Repository } = require("../out/git");
const { Review } = require("../out/review");
const { randomUUID } = require("node:crypto");

test("committed comparisons use the merge base even in a linked worktree", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "branchlight-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-C", root, ...args], { stdio: "pipe" });
  const file = randomUUID() + ".ts";
  const renamed = randomUUID() + " name.ts";
  const added = randomUUID() + " #.ts";
  const removed = randomUUID() + " old.ts";
  const before = randomUUID();
  const after = randomUUID();
  git("init", "-b", "main");
  git("config", "user.email", randomUUID() + "@example.test");
  git("config", "user.name", randomUUID());
  for (const path of [file, renamed, removed])
    writeFileSync(join(root, path), path + before);
  git("add", ".");
  git("commit", "-m", randomUUID());
  const branch = randomUUID();
  const folder = join(root, branch);
  git("worktree", "add", "-b", branch, folder);
  writeFileSync(join(root, randomUUID()), randomUUID());
  git("add", ".");
  git("commit", "-m", randomUUID());
  writeFileSync(join(folder, file), after);
  writeFileSync(join(folder, added), after);
  unlinkSync(join(folder, removed));
  renameSync(join(folder, renamed), join(folder, renamed + "2"));
  git("-C", folder, "add", ".");
  git("-C", folder, "commit", "-m", randomUUID());
  writeFileSync(join(folder, file), randomUUID());
  git("-C", folder, "add", file);
  writeFileSync(join(folder, added), randomUUID());
  const repo = await Repository.at(folder);
  const result = await repo.compare("main");
  assert.deepEqual(
    (await repo.files(result.head)).sort(),
    [file, added, renamed + "2"].sort(),
  );
  assert.equal(result.branch, branch);
  assert.equal(result.changes.length, 4);
  assert.equal(
    await repo.stamp("main"),
    [result.head, result.target].join("\n"),
  );
  const change = (status) => result.changes.find((c) => c.status === status);
  assert.equal(await repo.blob(change("M").before), file + before);
  assert.equal(await repo.blob(change("M").after), after);
  assert.equal(change("A").added, 1);
  assert.equal(change("A").before, "");
  assert.equal(change("D").after, "");
  assert.equal(change("D").removed, 1);
  assert.equal(change("R").oldPath, renamed);
  assert.equal(change("R").path, renamed + "2");
  const untracked = randomUUID() + " space.txt";
  writeFileSync(join(folder, untracked), before + "\n" + after);
  const local = await repo.compare("HEAD", "Local Changes");
  assert.deepEqual(
    local.changes.map((x) => x.path).sort(),
    [file, added, untracked].sort(),
  );
  const working = await repo.compare("main", "Working Tree");
  assert.equal(working.changes.length, 5);
  assert.equal(working.changes.find((c) => c.path === untracked).added, 2);
  const reviewed = new Review(working.changes);
  for (const item of working.changes) reviewed.toggle(item);
  writeFileSync(join(folder, added), randomUUID());
  const refreshed = await repo.refresh(working);
  const remaining = new Review(
    refreshed.changes,
    Object.fromEntries(reviewed.reviewed),
  );
  assert.equal(remaining.reviewed.size, 4);
  assert.equal(remaining.reviewed.has(added), false);
  assert.deepEqual((await repo.compare("main")).changes, result.changes);
  assert.equal(
    git("-C", folder, "show", ":" + file).toString(),
    await repo.blob(local.changes.find((c) => c.path === file).after),
  );
  await assert.rejects(repo.compare("--help"));
});
test("navigation wraps and skips reviewed files", () => {
  const visible = Array.from({ length: 4 }, () => ({
    path: randomUUID(),
    version: randomUUID(),
  }));
  const [a, b, c, d] = visible;
  const review = new Review(visible);
  assert.equal(review.step({ visible, direction: -1 }), d);
  assert.equal(review.step({ visible, path: d.path }), a);
  for (const item of [a, b, d]) review.toggle(item);
  assert.equal(review.step({ visible, path: d.path, skipReviewed: true }), c);
  review.toggle(c);
  assert.equal(
    review.step({ visible, path: a.path, skipReviewed: true }),
    undefined,
  );
  assert.equal(review.toggle(a), false);
});
test("review state resets for changed or removed diffs", () => {
  const changes = Array.from({ length: 3 }, () => ({
    path: randomUUID(),
    version: randomUUID(),
  }));
  const review = new Review(changes);
  for (const item of changes) review.toggle(item);
  const [a, b] = changes;
  const next = new Review(
    [a, { ...b, version: randomUUID() }],
    Object.fromEntries(review.reviewed),
  );
  assert.deepEqual([...next.reviewed.keys()], [a.path]);
});
test("an incomplete Git override in the host does not break branch discovery", async (t) => {
  const prev = process.env;
  process.env = {
    ...prev,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "color.ui",
  };
  delete process.env.GIT_CONFIG_VALUE_0;
  t.after(() => {
    process.env = prev;
  });
  await Repository.at(process.cwd());
  assert.equal(process.env.GIT_CONFIG_COUNT, "1");
});

test("resolving a file advances in filtered order and stops on the final file", () => {
  const changes = Array.from({ length: 4 }, () => ({
    path: randomUUID(),
    version: randomUUID(),
  }));
  const [first, hidden, middle, last] = changes;
  const review = new Review(changes);
  const visible = [first, middle, last];
  assert.equal(review.afterResolution({ path: middle.path, visible }), last);
  assert.equal(review.afterResolution({ path: last.path, visible }), first);
  assert.equal(
    review.afterResolution({ path: hidden.path, visible }),
    undefined,
  );
  assert.equal(
    review.afterResolution({ path: last.path, visible: [last] }),
    undefined,
  );
  assert.equal(review.reviewed.size, 0);
});
