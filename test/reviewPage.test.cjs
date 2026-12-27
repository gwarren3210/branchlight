const { test } = require("node:test");
const assert = require("node:assert/strict");
const { reviewPage } = require("../out/reviewPage");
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
  assert.match(page, /<button id="native">Cursor diff/);
  assert.match(page, /<button id="review">✓ Mark reviewed/);
  assert.match(page, /\.line > code\{background:transparent;color:inherit/);
  assert.doesNotMatch(page, /\.line span,/);
});
