import { diffLines } from "diff";
import MarkdownIt from "markdown-it";
import hljs from "highlight.js/lib/common";
import { randomBytes } from "node:crypto";
import { extname } from "node:path";
import type { Discussion } from "./discussion";

const md = new MarkdownIt({ html: false, linkify: false }).disable("image");
const escape = md.utils.escapeHtml;
md.validateLink = (url) => /^https:\/\//i.test(url);
export type Card = { row: Discussion; line: number; selected: boolean };
type Input = {
  before: string;
  after: string;
  path: string;
  cards: Card[];
  anchors?: ReadonlyMap<string, unknown>;
  page?: number;
  pr?: number;
  general?: Discussion[];
  unmapped?: Discussion[];
  base: string;
  mode: string;
  reviewed: boolean;
};
export function card({ row, selected }: Card) {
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
    (row.id ? 'data-thread="' + escape(row.id) + '" ' : "") +
    (selected ? 'id="target" ' : "") +
    (selected || (row.id && !row.resolved && !row.outdated) ? "open" : "") +
    "><summary>" +
    escape(row.source) +
    " · " +
    (row.outdated ? "Outdated · " : "") +
    (row.resolved
      ? "Resolved"
      : row.id
        ? "Open thread"
        : escape(
            row.messages[0].body
              .replace(/<!--[\s\S]*?-->/g, "")
              .trim()
              .slice(0, 85),
          )) +
    "</summary>" +
    messages +
    (row.id
      ? "<footer>" +
        (row.canReply ? '<button data-action="compose">Reply</button>' : "") +
        (row.resolved
          ? row.canReopen
            ? '<button data-action="reopen">Reopen on GitHub</button>'
            : ""
          : row.canResolve
            ? '<button data-action="resolve">Resolve on GitHub</button>'
            : "") +
        '<span role="status"></span></footer>' +
        (row.canReply
          ? '<section hidden><textarea rows="3" aria-label="Reply to review thread" placeholder="Write a reply…"></textarea><button data-action="reply">Post reply on GitHub</button> <button data-action="cancel">Cancel</button></section>'
          : "")
      : "") +
    "</details>"
  );
}
export function reviewPage({
  before,
  after,
  path,
  cards,
  general = [],
  anchors,
  page,
  pr,
  unmapped = [],
  base,
  mode,
  reviewed,
}: Input) {
  const commentList = (rows: Discussion[]) =>
    rows.map((row) => card({ row, line: 0, selected: false })).join("");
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
      const key = chunk.removed ? "LEFT" + a : "RIGHT" + b;
      const plus = anchors?.has(key)
        ? '<button class="plus" data-new="' +
          key +
          '" title="Comment on line ' +
          (b || a) +
          '" aria-label="Comment on line ' +
          (b || a) +
          '">+</button>'
        : "";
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
          "</code>" +
          plus +
          "</div>",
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
 .plus{position:absolute;left:3px;top:0;background:var(--vscode-button-background);color:var(--vscode-button-foreground);padding:0;width:20px;height:20px;font:bold 17px/20px system-ui;opacity:0;z-index:1}
 .line:hover .plus,.plus:focus-visible{opacity:1}
 .plus:enabled:hover{background:var(--vscode-button-hoverBackground)}
 .draft{max-width:850px;margin:10px 4%;border:1px solid var(--vscode-focusBorder);border-radius:7px;background:var(--vscode-editorWidget-background);scroll-margin:80px}
 .draft strong{display:block;margin-bottom:8px}.draft [role=status]{margin-left:10px}
 .draft button.publish{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
 .line{position:relative;display:grid;grid-template-columns:4em 4em 2em 1fr;font:var(--vscode-editor-font-size)/1.55 var(--vscode-editor-font-family);min-height:1.55em}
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
 footer,section{padding:10px 16px;border-top:1px solid var(--vscode-panel-border)}
 footer{display:flex;gap:8px;align-items:center}
 textarea{box-sizing:border-box;width:100%;resize:vertical;padding:9px;margin-bottom:8px;background:var(--vscode-input-background);color:var(--vscode-input-foreground);font:inherit;border:1px solid var(--vscode-focusBorder);border-radius:5px}
 [data-action="reply"]{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
 article :last-child{margin-bottom:0}
 </style></head><body>
 <nav><b>${escape(path)}</b><small>${escape(base)} ↔ ${escape(mode)} · ${cards.length} ${cards.length === 1 ? "thread" : "threads"}</small>
 ${pr ? '<button data-new="general">New PR comment</button>' : ""}
 ${general.length || pr ? '<button id="general">PR comments (' + general.length + ")</button>" : ""}
 <button id="jump"${cards.length ? "" : " disabled"}>Next thread ↓</button><button id="native">Cursor diff</button><button id="review">${reviewed ? "Undo review" : "✓ Mark reviewed"}</button></nav>
 <template id="compose"><div class="draft"><section><strong></strong><textarea required rows="4" aria-label="New GitHub comment" placeholder="Leave a comment… Markdown supported"></textarea><button class="publish">Post on GitHub</button> <button type="button">Cancel</button><span role="status"></span></section></div></template>
 <aside hidden>${commentList(general)}</aside>
 ${unmapped.length ? "<details><summary>Other file threads (" + unmapped.length + ")</summary>" + commentList(unmapped) + "</details>" : ""}
 <main>${lines.join("")}</main>
 <script nonce="${nonce}">
 const api=acquireVsCodeApi();
 const threads=Array.from(document.querySelectorAll("main details"));
 const aside=document.querySelector("aside");
 const drafts=new Map();
 function compose(button){
   const key=button.dataset.new;
   if(drafts.has(key)){drafts.get(key).querySelector("textarea").focus();return}
   const form=document.querySelector("#compose").content.firstElementChild.cloneNode(true);
   drafts.set(key,form);
   const input=form.querySelector("textarea");
   const status=form.querySelector("[role=status]");
   form.querySelector("strong").textContent="PR #${pr} · "+(key==="general"?"General comment":(key.startsWith("LEFT")?"Removed line ":"Line ")+key.replace(/[^0-9]/g,""));
   form.querySelector('[type=button]').onclick=()=>{drafts.delete(key);form.remove();button.focus()};
   form.querySelector(".publish").onclick=e=>{
     e.preventDefault();
     if(!input.value.trim()||input.disabled)return;
     form.querySelectorAll("button,textarea").forEach(el=>el.disabled=true);
     status.textContent="Posting…";
     api.postMessage({action:"create",page:${page ?? 0},key,body:input.value});
   };
   if(key==="general"){document.querySelector("nav").after(form)}else button.closest(".line").after(form);
   input.focus();form.scrollIntoView({block:"nearest"});
 }
 document.querySelectorAll("[data-new]").forEach(button=>button.onclick=()=>compose(button));
 document.querySelector("#general")?.addEventListener("click",()=>{aside.hidden=!aside.hidden;if(!aside.hidden)window.scrollTo(0,0)});
 document.addEventListener("click",event=>{
   const action=event.target.dataset.action;
   if(!action)return;
   const thread=event.target.closest("details[data-thread]");
   if(!thread)return;
   const editor=thread.querySelector("section");
   const input=thread.querySelector("textarea");
   if(action==="compose"){editor.hidden=false;input.focus();return}
   if(action==="cancel"){editor.hidden=true;input.value="";return}
   if(action==="reply"&&!input.value.trim()){input.focus();return}
   if(action!=="reply"&&input?.value.trim()){thread.querySelector('[role=status]').textContent="Post or cancel your draft first.";return}
   thread.querySelectorAll("button,textarea").forEach(el=>el.disabled=true);
   thread.querySelector('[role=status]').textContent="Updating GitHub…";
   api.postMessage({id:thread.dataset.thread,action,body:action==="reply"?input.value:undefined});
 });
 let current=document.querySelector("#target")||threads.find(t=>t.open)||threads[0];
 function jump(t){current=t;t.open=true;t.scrollIntoView({block:"start"})}
 if(current?.open)jump(current);
 else if(!current)document.querySelector(".add,.del")?.scrollIntoView({block:"center"});
 document.querySelector("#jump").onclick=()=>jump(threads[(threads.indexOf(current)+1)%threads.length]);
 for(const name of ["native","review"])document.getElementById(name).onclick=()=>api.postMessage(name);
 window.addEventListener("message",({data})=>{
   if(data.created){
     const draft=drafts.get(data.created);
     if(!draft)return;
     if(data.error){
       draft.querySelectorAll("button,textarea").forEach(el=>el.disabled=false);
       draft.querySelector("[role=status]").textContent=data.error;
       return;
     }
     drafts.delete(data.created);
     const template=document.createElement("template");
     template.innerHTML=data.html;
     const added=template.content.firstElementChild;
     added.open=true;
     if(data.created==="general"){
       draft.remove();aside.hidden=false;aside.prepend(added);
       document.querySelector("#general").textContent="PR comments ("+aside.children.length+")";
     }else{
       draft.replaceWith(added);
       threads.splice(0,threads.length,...document.querySelectorAll("main details"));
       current=added;
       document.querySelector("#jump").disabled=false;
       const label=document.querySelector("nav small");
       label.textContent=label.textContent.replace(/[0-9]+ threads?$/,threads.length+(threads.length===1?" thread":" threads"));
     }
     added.scrollIntoView({block:"nearest"});
     return;
   }
   if("reviewed" in data){document.querySelector("#review").textContent=data.reviewed?"Undo review":"✓ Mark reviewed";return}
   const thread=Array.from(document.querySelectorAll("[data-thread]")).find(el=>el.dataset.thread===data.id);
   if(!thread)return;
   if(data.error){
     thread.querySelectorAll("button,textarea").forEach(el=>el.disabled=false);
     thread.querySelector('[role=status]').textContent=data.error;
     return;
   }
   const template=document.createElement("template");
   template.innerHTML=data.html;
   const updated=template.content.firstElementChild;
   thread.replaceChildren(...updated.childNodes);
   thread.open=updated.open;
 });
 </script></body></html>`;
}
