const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const {
  anchorLine,
  DiscussionClient,
  commentable,
  CommentRange,
  commentCounts,
  source,
} = require("../out/discussion");

test("GitHub review author labels", () => {
  assert.equal(source({ login: "claude[bot]" }), "Claude");
  assert.equal(source({ login: "linear-code" }), "Linear");
  assert.equal(source({ login: "claude-fan" }), "GitHub");
  assert.equal(source(null), "GitHub");
});
test("counts threads once per file regardless of replies and excludes general comments", () => {
  const path = randomUUID();
  assert.deepEqual(
    commentCounts([
      { path, messages: [{}, {}] },
      { path, resolved: true, messages: [{}] },
      { messages: [{}] },
    ]).get(path),
    { open: 1, resolved: 1 },
  );
});
test("GitHub actions require permission and confirmed server responses", async (t) => {
  const client = new DiscussionClient(process.cwd());
  const id = randomUUID(),
    body = randomUUID();
  const row = {
    id,
    path: randomUUID(),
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
  assert.deepEqual(commentCounts([row]).get(row.path), {
    open: 0,
    resolved: 1,
  });
  await assert.rejects(client.act(row, "resolve"));
  await client.act(row, "reopen");
  assert.equal(row.resolved, false);
  assert.deepEqual(commentCounts([row]).get(row.path), {
    open: 1,
    resolved: 0,
  });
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
    anchor = {
      line: 4,
      side: "LEFT",
      startLine: 2,
      startSide: "LEFT",
      path: randomUUID(),
    };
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

test("ranges normalize direction and reject gaps or mixed sides", () => {
  const path = randomUUID();
  const anchors = new Map();
  for (const side of ["LEFT", "RIGHT"]) {
    for (const line of [1, 2, 3, 5])
      anchors.set(side + line, { path, line, side });
    const from = (start, key) => CommentRange.from({ anchors, start, key });
    assert.deepEqual(from(side + 1, side + 1), anchors.get(side + 1));
    for (const [a, b] of [
      [1, 3],
      [3, 1],
    ])
      assert.deepEqual(from(side + a, side + b), {
        path,
        line: 3,
        side,
        startLine: 1,
        startSide: side,
      });
    assert.equal(from(side + 1, side + 5), undefined);
    assert.equal(from(side + 1, side + 4), undefined);
  }
  assert.equal(
    CommentRange.from({ anchors, start: "LEFT1", key: "RIGHT2" }),
    undefined,
  );
});
test("only the author with permission can change a comment, after confirmation from GitHub", async (t) => {
  for (const inline of [true, false]) {
    const client = new DiscussionClient(process.cwd());
    const id = randomUUID(),
      body = randomUUID(),
      original = randomUUID();
    const message = {
      id,
      body: original,
      viewerCanUpdate: true,
      viewerCanDelete: true,
      viewerDidAuthor: false,
    };
    const row = { id: inline ? randomUUID() : undefined, messages: [message] };
    const kind = inline ? "PullRequestReviewComment" : "IssueComment";
    const mutation = t.mock.method(
      client,
      "mutate",
      async (query, variables) => {
        if (query.includes("delete" + kind)) {
          assert.deepEqual(variables, { id });
          return { clientMutationId: id };
        }
        assert.ok(query.includes("update" + kind));
        assert.deepEqual(variables, { id, body });
        return { updated: { id, body } };
      },
    );
    const edit = () => client.modify({ row, id, action: "edit", body });
    const remove = () => client.modify({ row, id, action: "delete" });
    await assert.rejects(edit());
    await assert.rejects(remove());
    message.viewerDidAuthor = true;
    message.viewerCanDelete = false;
    await assert.rejects(remove());
    await assert.rejects(client.modify({ row, id, action: "edit", body: " " }));
    assert.equal(mutation.mock.callCount(), 0);
    await edit();
    assert.equal(message.body, body);
    message.viewerCanDelete = true;
    mutation.mock.mockImplementationOnce(async () => ({}));
    await assert.rejects(remove());
    assert.equal(row.messages.length, 1);
    await remove();
    assert.equal(row.messages.length, 0);
    assert.equal(mutation.mock.callCount(), 3);
  }
});

test("reply and resolve checks permissions, posts once and only resolves a confirmed reply", async (t) => {
  const client = new DiscussionClient(process.cwd());
  const id = randomUUID(),
    body = randomUUID();
  const row = {
    id,
    canReply: true,
    canResolve: false,
    resolved: false,
    messages: [],
  };
  const submit = () => client.replyAndResolve({ row, body });
  const mutation = t.mock.method(client, "mutate", async () => ({}));
  await assert.rejects(submit(), /Cannot resolve/);
  row.canResolve = true;
  await assert.rejects(
    client.replyAndResolve({ row, body: " " }),
    /Cannot reply/,
  );
  assert.equal(mutation.mock.callCount(), 0);
  await assert.rejects(submit(), /Reply not confirmed/);
  assert.equal(mutation.mock.callCount(), 1);
  assert.equal(row.messages.length, 0);
  mutation.mock.mockImplementation(async (query, variables) => {
    if (query.includes("addPullRequestReviewThreadReply")) {
      assert.deepEqual(variables, { id, body });
      return { comment: { body, url: "https://github.com/" + randomUUID() } };
    }
    assert.match(query, /resolveReviewThread/);
    assert.deepEqual(variables, { id });
    return { thread: { id, isResolved: true, viewerCanUnresolve: true } };
  });
  assert.equal(await submit(), "resolved");
  assert.equal(row.resolved, true);
  assert.equal(row.messages.length, 1);
  assert.equal(mutation.mock.callCount(), 3);
  await assert.rejects(submit(), /Cannot resolve/);
  assert.equal(mutation.mock.callCount(), 3);
});
test("a failed resolution keeps the confirmed reply and permits a resolve-only retry", async (t) => {
  const client = new DiscussionClient(process.cwd());
  const id = randomUUID(),
    body = randomUUID();
  const row = {
    id,
    canReply: true,
    canResolve: true,
    resolved: false,
    messages: [],
  };
  const mutation = t.mock.method(client, "mutate", async () => {
    throw Error("offline");
  });
  mutation.mock.mockImplementationOnce(async () => ({
    comment: { body, url: "https://github.com/" + randomUUID() },
  }));
  assert.equal(await client.replyAndResolve({ row, body }), "replyPosted");
  assert.equal(row.resolved, false);
  assert.equal(row.messages.length, 1);
  mutation.mock.mockImplementation(async () => ({
    thread: { id, isResolved: true },
  }));
  await client.act(row, "resolve");
  assert.equal(mutation.mock.callCount(), 3);
  assert.equal(
    mutation.mock.calls.filter((call) =>
      call.arguments[0].includes("addPullRequestReviewThreadReply"),
    ).length,
    1,
  );
  assert.equal(row.resolved, true);
});
