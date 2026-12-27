const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const {
  anchorLine,
  DiscussionClient,
  issueKeys,
  source,
} = require("../out/discussion");

test("review providers and linked issue references", () => {
  assert.equal(source({ login: "claude[bot]" }), "Claude");
  assert.equal(source({ login: "linear-code" }), "Linear");
  assert.equal(source({ login: "claude-fan" }), "GitHub");
  assert.equal(source(null), "GitHub");
  assert.deepEqual(
    issueKeys(
      "work/AB-123 and AB-123 https://linear.app/org/issue/DEV-987/title",
    ),
    ["AB-123", "DEV-987"],
  );
});
test("Linear pagination groups replies under the resolved parent", async (t) => {
  const id = randomUUID(),
    token = randomUUID(),
    cursor = randomUUID();
  const message = {
    body: randomUUID(),
    createdAt: new Date().toISOString(),
    url: "https://linear.app/" + id,
    user: { displayName: randomUUID() },
  };
  const request = t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(url, "https://api.linear.app/graphql");
    assert.equal(opts.headers.Authorization, token);
    const vars = JSON.parse(opts.body).variables;
    assert.equal(vars.key, "AB-123");
    if (vars.cursor) assert.equal(vars.cursor, cursor);
    const nodes = vars.cursor
      ? [{ ...message, id, resolvedAt: message.createdAt }]
      : [
          {
            ...message,
            createdAt: new Date(Date.now() + 10000).toISOString(),
            id: randomUUID(),
            parentId: id,
          },
        ];
    return Response.json({
      data: {
        issue: {
          comments: {
            nodes,
            pageInfo: { hasNextPage: !vars.cursor, endCursor: cursor },
          },
        },
      },
    });
  });
  const rows = await new DiscussionClient(process.cwd()).linear(
    "AB-123",
    token,
  );
  assert.equal(request.mock.callCount(), 2);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].messages.length, 2);
  assert.equal(rows[0].messages[0].author.login, message.user.displayName);
  assert.equal(rows[0].resolved, true);
});
test("Linear access failure does not expose credentials", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 401 }),
  );
  await assert.rejects(
    new DiscussionClient(process.cwd()).linear("AB-123", randomUUID()),
    { message: "Linear request failed" },
  );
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
