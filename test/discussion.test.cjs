const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const {
  anchorLine,
  DiscussionClient,
  commentable,
  commentCounts,
  source,
} = require("../out/discussion");

test("GitHub review author labels", () => {
  assert.equal(source({ login: "claude[bot]" }), "Claude");
  assert.equal(source({ login: "linear-code" }), "Linear");
  assert.equal(source({ login: "claude-fan" }), "GitHub");
  assert.equal(source(null), "GitHub");
});
test("counts replies by file and excludes general comments", () => {
  const path = randomUUID();
  assert.equal(
    commentCounts([
      { path, messages: [{}, {}] },
      { path, messages: [{}] },
      { messages: [{}] },
    ]).get(path),
    3,
  );
});
test("GitHub actions require permission and confirmed server responses", async (t) => {
  const client = new DiscussionClient(process.cwd());
  const id = randomUUID(),
    body = randomUUID();
  const row = {
    id,
    messages: [],
    canReply: true,
    canResolve: true,
    resolved: false,
  };
  const calls = t.mock.method(client, "mutate", async (query, variables) => {
    assert.equal(variables.id, id);
    if (query.includes("addPullRequestReviewThreadReply")) {
      assert.equal(variables.body, body);
      return { comment: { body, url: "https://github.com/" + randomUUID() } };
    }
    const resolved = !query.includes("unresolveReviewThread");
    return {
      thread: {
        id,
        isResolved: resolved,
        viewerCanReply: true,
        viewerCanResolve: !resolved,
        viewerCanUnresolve: resolved,
      },
    };
  });
  await client.act(row, "reply", body);
  assert.equal(row.messages[0].body, body);
  await client.act(row, "resolve");
  assert.equal(row.resolved, true);
  await assert.rejects(client.act(row, "resolve"));
  await client.act(row, "reopen");
  assert.equal(row.resolved, false);
  await assert.rejects(client.act(row, "reply", " "));
  assert.equal(calls.mock.callCount(), 3);
});
test("inline comments follow shifted code and skip missing or ambiguous anchors", () => {
  const body = randomUUID();
  const prefix = randomUUID();
  const text = [prefix, body, "}"].join("\n");
  assert.equal(anchorLine(text, text, 2), 2);
  assert.equal(anchorLine(text, "\n" + text, 2), 3);
  assert.equal(
    anchorLine(text, text.replace(body, randomUUID()), 2),
    undefined,
  );
  assert.equal(anchorLine(text, text + "\n" + text, 2), undefined);
  assert.equal(anchorLine(text, text, 4), undefined);
});
test("comment targets match the PR side and skip local-only lines", () => {
  const path = randomUUID(),
    removed = randomUUID(),
    added = randomUUID(),
    same = randomUUID();
  const patch = [
    "@@ -1,2 +1,2 @@",
    "-" + removed,
    "+" + added,
    " " + same,
  ].join("\n");
  const anchors = commentable(
    path,
    patch,
    removed + "\n" + same,
    added + "\n" + same,
  );
  assert.deepEqual(anchors.get("LEFT1"), { path, line: 1, side: "LEFT" });
  assert.deepEqual(anchors.get("RIGHT1"), { path, line: 1, side: "RIGHT" });
  assert.equal(anchors.get("RIGHT2").line, 2);
  assert.equal(
    commentable(path, patch, removed, randomUUID()).has("RIGHT1"),
    false,
  );
});
test("new threads and PR comments only submit to the original open revision", async (t) => {
  const client = new DiscussionClient(process.cwd());
  const pull = {
    number: 1,
    id: randomUUID(),
    state: "OPEN",
    headRefOid: randomUUID(),
    baseRefOid: randomUUID(),
  };
  const body = randomUUID(),
    anchor = { line: 4, side: "LEFT", path: randomUUID() };
  const message = { url: "https://github.com/" + randomUUID(), body };
  const current = t.mock.method(client, "pull", async () => pull);
  const mutation = t.mock.method(client, "mutate", async (query, variables) => {
    if (query.includes("addPullRequestReviewThread")) {
      assert.deepEqual(variables.input, {
        ...anchor,
        pullRequestId: pull.id,
        body,
      });
      return { thread: { id: randomUUID(), comments: { nodes: [message] } } };
    }
    assert.ok(query.includes("addComment"));
    assert.deepEqual(variables, { id: pull.id, body });
    return { commentEdge: { node: message } };
  });
  const thread = await client.create(pull, body, anchor);
  assert.equal(thread.left, true);
  assert.equal(thread.line, anchor.line);
  assert.equal((await client.create(pull, body)).messages[0], message);
  await assert.rejects(client.create(pull, "  "), /Empty/);
  current.mock.mockImplementation(async () => ({
    ...pull,
    headRefOid: randomUUID(),
  }));
  await assert.rejects(client.create(pull, body, anchor), /PR changed/);
  assert.equal(mutation.mock.callCount(), 2);
});
