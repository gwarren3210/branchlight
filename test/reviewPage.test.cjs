const { test } = require("node:test");
const assert = require("node:assert/strict");
const { reviewPage, card } = require("../out/reviewPage");
const { randomUUID } = require("node:crypto");
test("review page places each thread immediately after its own side's line and escapes remote content", () => {
  const before = randomUUID(),
    after = randomUUID();
  const cards = [true, false].map((left) => ({
    line: 1,
    selected: false,
    row: {
      id: randomUUID(),
      left,
      resolved: left,
      source: "GitHub",
      messages: [
        {
          createdAt: new Date().toISOString(),
          body:
            (left ? "Removed" : "Added") +
            " **review** <script>alert(1)</script> ![a](https://example.com/a) [b](command:test)",
          url: "https://github.com/",
          author: { login: randomUUID() },
        },
      ],
    },
  }));
  const page = reviewPage({
    before: before + "\n",
    after: after + "\n",
    cards,
    path: "file.txt",
    mode: "HEAD",
    base: "main",
    reviewed: false,
  });
  assert.ok(page.indexOf(before) < page.indexOf("Removed <strong>review"));
  assert.ok(page.indexOf("Removed <strong>review") < page.indexOf(after));
  assert.ok(page.indexOf(after) < page.indexOf("Added <strong>review"));
  assert.doesNotMatch(page, /<script>alert|<img|href="command:/);
  assert.match(page, /<details [^>]*open>/);
});

test("files without comments retain the toolbar and working review actions", () => {
  const page = reviewPage({
    before: "",
    after: randomUUID(),
    cards: [],
    path: "example.ts",
    mode: "Working Tree",
    base: "main",
    reviewed: false,
  });
  assert.match(page, /<button id="jump" disabled>/);
  assert.doesNotMatch(page, /Cursor diff/);
  assert.match(page, /id="overview"/);
  assert.match(page, /<button id="review">✓ Mark reviewed/);
  assert.match(page, /\.line > code\{background:transparent;color:inherit/);
  assert.doesNotMatch(page, /\.line span,/);
});

test("range labels and ownership controls keep raw Markdown safe", () => {
  const message = {
    id: randomUUID(),
    createdAt: new Date(),
    body: "</textarea><script>bad()</script>",
    viewerCanUpdate: true,
    viewerCanDelete: true,
  };
  const row = {
    source: "GitHub",
    id: randomUUID(),
    messages: [message],
    line: 4,
    startLine: 2,
  };
  const render = () => card({ row });
  assert.doesNotMatch(render(), /data-action="(edit|delete)"/);
  message.viewerDidAuthor = true;
  assert.match(render(), /Lines 2–4/);
  assert.match(render(), /data-action="edit"/);
  assert.match(render(), /data-action="confirm"/);
  assert.doesNotMatch(render(), /<script>/);
});

test("thread headers show permitted GitHub actions even when collapsed", () => {
  const row = {
    id: randomUUID(),
    source: "GitHub",
    messages: [],
    canResolve: true,
  };
  const render = () => card({ row });
  assert.match(render(), /<summary>[^<]*<button data-action="resolve"/);
  row.resolved = true;
  assert.doesNotMatch(render(), /data-action="resolve"|data-action="reopen"/);
  row.canReopen = true;
  assert.match(
    render(),
    /data-resolved="true" ><summary>[^<]*<button data-action="reopen"/,
  );
});

test("even a targeted resolved thread stays collapsed and is skipped by navigation", () => {
  const row = {
    id: randomUUID(),
    source: "GitHub",
    resolved: true,
    messages: [],
  };
  const target = { row, selected: true, line: 1 };
  assert.doesNotMatch(card(target), /<details [^>]*open>/);
  const page = reviewPage({
    before: "",
    after: randomUUID(),
    path: "file.txt",
    mode: "HEAD",
    base: "main",
    cards: [target],
  });
  assert.match(page, /<button id="jump" disabled>/);
});

test("reply and resolve is offered only on open threads with both permissions", () => {
  const row = {
    id: randomUUID(),
    source: "GitHub",
    messages: [],
    canReply: true,
    canResolve: true,
  };
  const render = () => card({ row });
  assert.match(render(), /data-action="replyAndResolve"/);
  assert.match(render(), /data-action="reply"/);
  row.resolved = true;
  assert.doesNotMatch(render(), /data-action="replyAndResolve"/);
  row.resolved = false;
  row.canResolve = false;
  assert.doesNotMatch(render(), /data-action="replyAndResolve"/);
  row.canResolve = true;
  row.canReply = false;
  assert.doesNotMatch(render(), /data-action="replyAndResolve"/);
});
