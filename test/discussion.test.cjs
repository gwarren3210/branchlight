const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const {
  anchorLine,
  DiscussionClient,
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
