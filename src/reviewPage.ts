import { diffLines } from "diff";
import MarkdownIt from "markdown-it";
import hljs from "highlight.js/lib/common";
import { randomBytes } from "node:crypto";
import { extname } from "node:path";
import type { Discussion } from "./discussion";

const md = new MarkdownIt({ html: false, linkify: false }).disable("image");
const escape = md.utils.escapeHtml;
md.validateLink = (url) => /^https:\/\//i.test(url);
type Card = { row: Discussion; line: number; selected: boolean };
type Input = {
  before: string;
  after: string;
  path: string;
  cards: Card[];
  base: string;
  mode: string;
  reviewed: boolean;
};
function card({ row, selected }: Card) {
  const messages = row.messages
    .map((message) => {
      const author = message.author?.login ?? "Unknown";
      const url = /^https:\/\//.test(message.url)
        ? '<a href="' + escape(message.url) + '">Open original ↗</a>'
        : "";
      return (
        "<article><header><b>" +
        escape(author) +
        "</b><time>" +
        escape(new Date(message.createdAt).toLocaleString()) +
        "</time>" +
        url +
        "</header>" +
        md.render(message.body.replace(/<!--[\s\S]*?-->/g, "")) +
        "</article>"
      );
    })
    .join("");
  return (
    "<details " +
    (selected ? 'id="target" ' : "") +
    (selected || !row.resolved ? "open" : "") +
    "><summary>" +
    escape(row.source) +
    " · " +
    (row.resolved ? "Resolved" : "Open thread") +
    "</summary>" +
    messages +
    "</details>"
  );
}
export function reviewPage({
  before,
  after,
  path,
  cards,
  base,
  mode,
  reviewed,
}: Input) {
  const nonce = randomBytes(18).toString("hex");
  const ext = extname(path).slice(1);
  const lang = hljs.getLanguage(ext) ? ext : undefined;
  const chunks = diffLines(before, after, { timeout: 1500 });
  if (!chunks) return;
  const lines: string[] = [];
  let old = 0,
    next = 0;
  for (const chunk of chunks) {
    const kind = chunk.added ? "add" : chunk.removed ? "del" : "same";
    const parts = chunk.value.split("\n");
    if (parts.at(-1) === "") parts.pop();
    for (const text of parts) {
      const a = chunk.added ? "" : ++old,
        b = chunk.removed ? "" : ++next;
      const code =
        lang && text.length < 3000
          ? hljs.highlight(text, { language: lang, ignoreIllegals: true }).value
          : escape(text);
      lines.push(
        '<div class="line ' +
          kind +
          '"><span>' +
          a +
          "</span><span>" +
          b +
          "</span><i>" +
          (chunk.added ? "+" : chunk.removed ? "−" : " ") +
          "</i><code>" +
          code +
          "</code></div>",
      );
      for (const item of cards)
        if (item.line === (item.row.left ? a : b)) lines.push(card(item));
    }
  }
  return `<!doctype html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
 <style nonce="${nonce}">
 body{padding:0;background:var(--vscode-editor-background);color:var(--vscode-editor-foreground);font:var(--vscode-font-size) var(--vscode-font-family)}
 nav,header{display:flex;align-items:center;gap:12px}nav{position:sticky;top:0;z-index:2;background:var(--vscode-editor-background);border-bottom:1px solid var(--vscode-panel-border);padding:10px 14px;flex-wrap:wrap}
 nav b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:55vw}
 button{border:none;border-radius:5px;padding:5px 10px;background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground);cursor:pointer}
 button:disabled{opacity:.45;cursor:default}button:enabled:hover{background:var(--vscode-button-secondaryHoverBackground)}
 nav button:first-of-type,header a{margin-left:auto}
 #review{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
 .line{display:grid;grid-template-columns:4em 4em 2em 1fr;font:var(--vscode-editor-font-size)/1.55 var(--vscode-editor-font-family);min-height:1.55em}
 .line > span,.line > i{color:var(--vscode-editorLineNumber-foreground);user-select:none;text-align:right}
 .line > code{background:transparent;color:inherit;border:0;border-radius:0;padding:0;margin:0;font:inherit;text-align:left;user-select:text}
 .line > i{text-align:center;font-style:normal}.add{background:var(--vscode-diffEditor-insertedLineBackground,rgba(46,160,67,.17))}.del{background:var(--vscode-diffEditor-removedLineBackground,rgba(248,81,73,.16))}
 .add i{color:var(--vscode-gitDecoration-addedResourceForeground)}.del i{color:var(--vscode-gitDecoration-deletedResourceForeground)}
 code{white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2;font-family:var(--vscode-editor-font-family)}
 .hljs-keyword,.hljs-literal{color:#c586c0}.hljs-title,.hljs-type,.hljs-built_in{color:#4ec9b0}.hljs-string{color:#ce9178}.hljs-comment{color:#80a870}.hljs-number{color:#b5cea8}
 .vscode-light .hljs-keyword,.vscode-light .hljs-literal{color:#81269c}.vscode-light .hljs-string{color:#a31515}.vscode-light .hljs-title,.vscode-light .hljs-type,.vscode-light .hljs-built_in{color:#096953}
 details{border:1px solid var(--vscode-panel-border);border-left:3px solid var(--vscode-focusBorder);max-width:850px;margin:12px 3% 16px 6%;border-radius:7px;background:var(--vscode-editorWidget-background);scroll-margin-top:110px}
 summary{padding:9px 14px;cursor:pointer;font-weight:600}
 article{padding:12px 16px;line-height:1.55;overflow-wrap:anywhere;border-top:1px solid var(--vscode-panel-border)}
 time,nav small{color:var(--vscode-descriptionForeground)}
 article code{background:var(--vscode-textCodeBlock-background);padding:2px 4px;border-radius:4px}
 article pre{background:var(--vscode-textCodeBlock-background);padding:10px}
 article :last-child{margin-bottom:0}
 </style></head><body>
 <nav><b>${escape(path)}</b><small>${escape(base)} ↔ ${escape(mode)} · ${cards.length} ${cards.length === 1 ? "thread" : "threads"}</small>
 <button id="jump"${cards.length ? "" : " disabled"}>Next thread ↓</button><button id="native">Cursor diff</button><button id="review">${reviewed ? "Undo review" : "✓ Mark reviewed"}</button></nav>
 ${lines.join("")}
 <script nonce="${nonce}">
 const api=acquireVsCodeApi();
 const threads=Array.from(document.querySelectorAll("details"));
 let current=document.querySelector("#target")||threads.find(t=>t.open)||threads[0];
 function jump(t){current=t;t.open=true;t.scrollIntoView({block:"start"})}
 if(current?.open)jump(current);
 else if(!current)document.querySelector(".add,.del")?.scrollIntoView({block:"center"});
 document.querySelector("#jump").onclick=()=>jump(threads[(threads.indexOf(current)+1)%threads.length]);
 for(const name of ["native","review"])document.getElementById(name).onclick=()=>api.postMessage(name);
 window.addEventListener("message",e=>document.querySelector("#review").textContent=e.data.reviewed?"Undo review":"✓ Mark reviewed");
 </script></body></html>`;
}
