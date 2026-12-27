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
  const threadId = row.id ?? row.messages[0]?.id;
  const messages = row.messages
    .map((message) => {
      const author = message.author?.login ?? "Unknown";
      const url = /^https:\/\//.test(message.url)
        ? '<a href="' + escape(message.url) + '">Open original ↗</a>'
        : "";
      const mine = message.id && message.viewerDidAuthor;
      const edit = mine && message.viewerCanUpdate;
      const remove = mine && message.viewerCanDelete;
      return (
        '<article data-comment="' +
        escape(message.id ?? "") +
        '"><header><b>' +
        escape(author) +
        "</b><time>" +
        escape(new Date(message.createdAt).toLocaleString()) +
        "</time>" +
        url +
        (edit ? '<button data-action="edit">Edit</button>' : "") +
        (remove ? '<button data-action="delete">Delete</button>' : "") +
        "</header><div>" +
        md.render(message.body.replace(/<!--[\s\S]*?-->/g, "")) +
        "</div>" +
        (edit
          ? '<section class="edit" hidden><textarea rows="4" aria-label="Edit GitHub comment">' +
            escape(message.body) +
            '</textarea><button data-action="save">Save on GitHub</button> <button data-action="discard">Cancel</button></section>'
          : "") +
        (remove
          ? '<section class="delete" hidden>Delete this comment from GitHub? <button data-action="confirm">Delete permanently</button> <button data-action="discard">Cancel</button></section>'
          : "") +
        "</article>"
      );
    })
    .join("");
  return (
    "<details " +
    (threadId ? 'data-thread="' + escape(threadId) + '" ' : "") +
    (row.resolved ? 'data-resolved="true" ' : "") +
    (selected ? 'id="target" ' : "") +
    (!row.resolved && (selected || (row.id && !row.outdated)) ? "open" : "") +
    "><summary>" +
    (row.startLine && row.line
      ? "Lines " + row.startLine + "–" + row.line + " · "
      : "") +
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
    (row.resolved
      ? row.canReopen
        ? '<button data-action="reopen">Reopen on GitHub</button>'
        : ""
      : row.canResolve
        ? '<button data-action="resolve">Resolve on GitHub</button>'
        : "") +
    "</summary>" +
    messages +
    (row.id
      ? "<footer>" +
        (row.canReply ? '<button data-action="compose">Reply</button>' : "") +
        '<span role="status"></span></footer>' +
        (row.canReply
          ? '<section hidden class="reply-box"><textarea rows="3" aria-label="Reply to review thread" placeholder="Write a reply… Markdown supported"></textarea><div class="actions"><button data-action="cancel">Cancel</button><button data-action="reply" title="Post a reply on GitHub without changing thread status">Reply</button>' +
            (row.canResolve && !row.resolved
              ? '<button data-action="replyAndResolve" title="Post on GitHub, resolve this thread and go to the next open thread">Reply &amp; Resolve</button>'
              : "") +
            "</div></section>"
          : "")
      : '<span role="status"></span>') +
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
          '" title="Drag to select lines or Shift-click to extend. Comment on line ' +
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
 details[data-resolved]{border-left-color:var(--vscode-testing-iconPassed,#43a467)}
 details[data-resolved] > summary{color:var(--vscode-descriptionForeground)}
 summary button{float:right;margin-left:10px}
 summary{display:flow-root list-item;padding:9px 14px;cursor:pointer;font-weight:600}
 article{padding:12px 16px;line-height:1.55;overflow-wrap:anywhere;border-top:1px solid var(--vscode-panel-border)}
 time,nav small{color:var(--vscode-descriptionForeground)}
 article code{background:var(--vscode-textCodeBlock-background);padding:2px 4px;border-radius:4px}
 article pre{background:var(--vscode-textCodeBlock-background);padding:10px}
 footer,section{padding:10px 16px;border-top:1px solid var(--vscode-panel-border)}
 footer{display:flex;gap:8px;align-items:center}
 textarea{box-sizing:border-box;width:100%;resize:vertical;padding:9px;margin-bottom:8px;background:var(--vscode-input-background);color:var(--vscode-input-foreground);font:inherit;border:1px solid var(--vscode-focusBorder);border-radius:5px}
 header{flex-wrap:wrap;gap:6px 12px}
 header time,header a,footer [role=status]{font-size:.92em}
 header button,summary button,[data-action="cancel"]{background:transparent;color:var(--vscode-descriptionForeground)}
 summary{line-height:26px}
 details:has(>.reply-box:not([hidden]))>footer [data-action="compose"],footer:has(>[role=status]:empty):not(:has(button)),details:has(>.reply-box:not([hidden]))>footer:has([role=status]:empty){display:none}
 .reply-box{padding:12px 16px}
 .reply-box textarea{display:block;min-height:76px;line-height:1.5}
 .actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
 .actions button{font-weight:500;min-height:28px}
 .actions [data-action="cancel"]{margin-right:auto}
 .actions button:last-child{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
 .actions button:last-child:enabled:hover{background:var(--vscode-button-hoverBackground)}
 button:focus-visible,textarea:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:2px}
 footer [role=status]{color:var(--vscode-descriptionForeground)}
 footer [role=status].warning{color:var(--vscode-editorWarning-foreground)}
 article pre{overflow:auto}
 @media(max-width:560px){details{margin-inline:4px}.actions{gap:4px}.actions button{padding-inline:7px}}
 article :last-child{margin-bottom:0}
 main{padding-right:12px}
 #overview{position:fixed;right:0;bottom:0;width:12px;background:var(--vscode-editorOverviewRuler-background);z-index:1}
 #overview button{position:absolute;left:0;width:55%;min-height:3px;padding:0;border-radius:0;background:var(--vscode-editorOverviewRuler-addedForeground,#41ac65)}
 #overview .removed{background:var(--vscode-editorOverviewRuler-deletedForeground,#e05252)}
 #overview .conversation{left:45%;min-height:6px;background:var(--vscode-focusBorder,#489afa)}
 #overview .conversation.done{background:var(--vscode-testing-iconPassed,#43a467)}
 #overview button:hover{width:100%;left:0;z-index:2;filter:brightness(1.4)}
 #viewport{position:absolute;inset-inline:0;pointer-events:none;background:var(--vscode-scrollbarSlider-background,rgba(128,128,128,.25))}
 .line:has(.plus)>span{cursor:crosshair}
 .line.picked{box-shadow:inset 4px 0 var(--vscode-focusBorder,#489afa);background:var(--vscode-editor-selectionBackground,#25476a)}
 [data-action=confirm]{background:#b52c35;color:white}
 #notice{position:fixed;bottom:12px;left:12px;padding:8px;background:var(--vscode-editorWidget-background);z-index:3}
 </style></head><body>
 <nav><b>${escape(path)}</b><small>${escape(base)} ↔ ${escape(mode)} · ${cards.length} ${cards.length === 1 ? "thread" : "threads"}</small>
 ${pr ? '<button data-new="general">New PR comment</button>' : ""}
 ${general.length || pr ? '<button id="general">PR comments (' + general.length + ")</button>" : ""}
 <button id="jump"${cards.some((c) => !c.row.resolved) || unmapped.some((row) => !row.resolved) ? "" : " disabled"}>Next thread ↓</button><button id="review">${reviewed ? "Undo review" : "✓ Mark reviewed"}</button></nav>
 <template id="compose"><div class="draft"><section><strong></strong><textarea required rows="4" aria-label="New GitHub comment" placeholder="Leave a comment… Markdown supported"></textarea><button class="publish">Post on GitHub</button> <button type="button">Cancel</button><span role="status"></span></section></div></template>
 <aside hidden>${commentList(general)}</aside>
 ${unmapped.length ? "<details><summary>Other file threads (" + unmapped.length + ")</summary>" + commentList(unmapped) + "</details>" : ""}
 <div id="notice" hidden role="status"></div><div id="overview" aria-label="Diff overview"><div id="viewport"></div></div>
 <main>${lines.join("")}</main>
 <script nonce="${nonce}">
 const api=acquireVsCodeApi();
 const threads=Array.from(document.querySelectorAll("main details"));
 const aside=document.querySelector("aside");
 const other=document.querySelector("body>details");
 const fileThreads=()=>threads.concat(Array.from(other?.querySelectorAll("details[data-thread]")??[]));
 const drafts=new Map();
 const buttons=new Map([...document.querySelectorAll(".plus")].map(b=>[b.dataset.new,b]));
 let active,drag;
 const notice=document.querySelector("#notice");
 const number=b=>Number(b.dataset.new.replace(/[^0-9]/g,""));
 const side=b=>b.dataset.new.startsWith("LEFT")?"LEFT":"RIGHT";
 function range(a,b){
   if(!a||!b||side(a)!==side(b))return;
   const lines=[];
   for(let n=Math.min(number(a),number(b));n<=Math.max(number(a),number(b));n++){
     const button=buttons.get(side(a)+n);
     if(!button)return;
     lines.push(button.closest(".line"));
   }
   return lines;
 }
 function paint(preview=[]){
   document.querySelectorAll(".picked").forEach(el=>el.classList.remove("picked"));
   for(const form of drafts.values())for(const line of form.lines)line.classList.add("picked");
   for(const line of preview)line.classList.add("picked");
 }
 function forget(form){
   drafts.delete(form.key);
   if(active===form)active=null;
   form.remove();paint();
 }
 function compose(button,origin=button,previous){
   const general=button.dataset.new==="general";
   const lines=general?[]:range(origin,button);
   notice.hidden=true;
   paint();
   if(!lines){
     notice.textContent="Choose consecutive GitHub lines on the same side of the diff.";
     notice.hidden=false;return;
   }
   const start=general?"general":lines[0].querySelector(".plus").dataset.new;
   const key=general?"general":lines.at(-1).querySelector(".plus").dataset.new;
   const existing=drafts.get(key);
   if(existing&&existing!==previous){if(!general)active=existing;existing.querySelector("textarea").focus();return}
   if(previous?.querySelector("textarea").disabled)return;
   const form=previous||document.querySelector("#compose").content.firstElementChild.cloneNode(true);
   if(previous)drafts.delete(previous.key);
   Object.assign(form,{key,lines,origin});
   drafts.set(key,form);
   if(!general)active=form;
   const input=form.querySelector("textarea");
   const status=form.querySelector("[role=status]");
   const label=general?"General comment":(side(button)==="LEFT"?"Removed ":"")+(lines.length>1?"Lines "+start.slice(side(button).length)+"–":"Line ")+key.slice(side(button).length);
   form.querySelector("strong").textContent="PR #${pr} · "+label;
   form.querySelector('[type=button]').onclick=()=>{forget(form);button.focus()};
   form.querySelector(".publish").onclick=e=>{
     e.preventDefault();
     if(!input.value.trim()||input.disabled)return;
     form.querySelectorAll("button,textarea").forEach(el=>el.disabled=true);
     status.textContent="Posting…";
     api.postMessage({action:"create",page:${page ?? 0},key,start,body:input.value});
   };
   if(general)document.querySelector("nav").after(form);else lines.at(-1).after(form);
   paint();input.focus();form.scrollIntoView({block:"nearest"});
 }
 const plusAt=e=>e.target.closest(".line")?.querySelector(".plus");
 document.addEventListener("pointerdown",e=>{
   if(e.button!==0||!e.target.matches(".plus,.line>span")||!plusAt(e))return;
   e.preventDefault();
   const previous=e.shiftKey?active:null;
   drag={origin:previous?.origin||plusAt(e),previous};
   paint(range(drag.origin,plusAt(e)));
 });
 document.addEventListener("pointermove",e=>{if(drag)paint(range(drag.origin,plusAt(e)))});
 document.addEventListener("pointerup",e=>{
   if(!drag)return;
   const {origin,previous}=drag;drag=null;
   if(plusAt(e))compose(plusAt(e),origin,previous);else paint();
 });
 function stop(){drag=null;paint();notice.hidden=true}
 window.addEventListener("blur",stop);
 document.addEventListener("pointercancel",stop);
 document.addEventListener("keydown",e=>{if(e.key==="Escape")stop()});
 document.querySelectorAll("[data-new]").forEach(button=>button.onclick=e=>{
   if(button.dataset.new==="general")compose(button);
   else if(e.detail===0)compose(button,e.shiftKey&&active?active.origin:button,e.shiftKey?active:null);
 });
 document.querySelector("#general")?.addEventListener("click",()=>{aside.hidden=!aside.hidden;if(!aside.hidden)window.scrollTo(0,0)});
 document.addEventListener("click",event=>{
   const action=event.target.dataset.action;
   if(!action)return;
   const thread=event.target.closest("details[data-thread]");
   if(!thread)return;
   event.preventDefault();
   const article=event.target.closest("article");
   const editor=thread.querySelector(":scope > section");
   const status=thread.querySelector('[role=status]');
   status.classList.remove("warning");
   const opened=thread.querySelector("section:not([hidden])");
   if(action==="cancel"||action==="discard"){
     const section=event.target.closest("section");
     section.hidden=true;
     const input=section.querySelector("textarea");
     if(input)input.value=input.defaultValue;
     if(article)article.querySelector("div").hidden=false;
     status.textContent="";return;
   }
   if(opened&&!opened.contains(event.target)){
     status.textContent="Finish or cancel the open action first.";return;
   }
   if(["edit","delete","compose"].includes(action)){
     const section=article?article.querySelector("."+action):editor;
     status.textContent="";
     section.hidden=false;
     if(action==="edit")article.querySelector("div").hidden=true;
     section.querySelector("textarea")?.focus();return;
   }
   const input=opened?.querySelector("textarea");
   if(input&&!input.value.trim()){input.focus();return}
   thread.querySelectorAll("button,textarea").forEach(el=>el.disabled=true);
   status.textContent=action==="replyAndResolve"?"Posting reply and resolving…":action==="reply"?"Posting reply…":"Updating GitHub…";
   const hasDraft=hasOpenDraft(input);
   api.postMessage({id:thread.dataset.thread,hasDraft,page:${page ?? 0},comment:article?.dataset.comment,action:action==="save"?"edit":action==="confirm"?"delete":action,body:input?.value});
 });
 function hasOpenDraft(submitting){
   return drafts.size>0||Array.from(document.querySelectorAll("details section:not([hidden]) textarea")).some(input=>input!==submitting);
 }
 const unresolved=t=>!t.hasAttribute("data-resolved");
 let current=document.querySelector("#target")||fileThreads().find(unresolved);
 function jump(t){
   current=t;
   if(other?.contains(t))other.open=true;
   if(unresolved(t))t.open=true;
   t.scrollIntoView({block:"start"});
 }
 if(current)jump(current);
 else document.querySelector(".add,.del")?.scrollIntoView({block:"center"});
 function jumpNext(from){
   const items=fileThreads();
   const start=items.indexOf(from)+1;
   const next=items.slice(start).concat(items.slice(0,start)).find(unresolved);
   if(next)jump(next);
 }
 document.querySelector("#jump").onclick=()=>jumpNext(current);
 document.querySelector("#review").onclick=()=>api.postMessage("review");
 window.addEventListener("message",({data})=>{
   if(data.created){
     const draft=drafts.get(data.created);
     if(!draft)return;
     if(data.error){
       draft.querySelectorAll("button,textarea").forEach(el=>el.disabled=false);
       draft.querySelector("[role=status]").textContent=data.error;
       return;
     }
     drafts.delete(data.created);if(active===draft)active=null;paint();
     const template=document.createElement("template");
     template.innerHTML=data.html;
     const added=template.content.firstElementChild;
     added.open=true;
     if(data.created==="general"){
       draft.remove();aside.hidden=false;aside.prepend(added);
       document.querySelector("#general").textContent="PR comments ("+aside.children.length+")";
     }else{
       draft.replaceWith(added);
       current=added;
       updateCounts();
     }
     added.scrollIntoView({block:"nearest"});
     return;
   }
   if("reviewed" in data){document.querySelector("#review").textContent=data.reviewed?"Undo review":"✓ Mark reviewed";return}
   const thread=Array.from(document.querySelectorAll("[data-thread]")).find(el=>el.dataset.thread===data.id);
   if(!thread)return;
   if(data.error){
     thread.open=true;
     thread.querySelectorAll("button,textarea").forEach(el=>el.disabled=false);
     thread.querySelector('[role=status]').textContent=data.error;
     return;
   }
   if(data.html===null){thread.remove();updateCounts();return}
   const template=document.createElement("template");
   template.innerHTML=data.html;
   const updated=template.content.firstElementChild;
   thread.replaceChildren(...updated.childNodes);
   if(data.warning){
     const status=thread.querySelector("[role=status]");
     status.classList.add("warning");
     status.textContent=data.warning;
     thread.open=true;
   }
   const resolved=updated.hasAttribute("data-resolved");
   thread.open=!resolved&&(thread.open||updated.open||!unresolved(thread));
   thread.toggleAttribute("data-resolved",resolved);
   updateCounts();
   if(data.advance && resolved && !hasOpenDraft())jumpNext(thread);
 });
 function updateCounts(){
   threads.splice(0,threads.length,...document.querySelectorAll("main details"));
   const items=fileThreads();
   if(!items.includes(current))current=null;
   document.querySelector("#jump").disabled=!items.some(unresolved);
   const label=document.querySelector("nav small");
   label.textContent=label.textContent.replace(/[0-9]+ threads?$/,threads.length+(threads.length===1?" thread":" threads"));
   const general=document.querySelector("#general");
   if(general)general.textContent="PR comments ("+aside.children.length+")";
   if(other)other.querySelector("summary").textContent="Other file threads ("+other.querySelectorAll("details").length+")";
   overview();
 }
 const rail=document.querySelector("#overview"), viewport=document.querySelector("#viewport");
 function position(){
   viewport.style.top=100*scrollY/document.documentElement.scrollHeight+"%";
 }
 function overview(){
   rail.style.top=document.querySelector("nav").offsetHeight+"px";
   const height=document.documentElement.scrollHeight;
   viewport.style.height=100*innerHeight/height+"%";
   position();
   const fragment=document.createDocumentFragment();
   function mark(first,last,kind,title){
     const marker=document.createElement("button");
     marker.className=kind;
     if(first.hasAttribute("data-resolved"))marker.classList.add("done");
     marker.title=title;marker.setAttribute("aria-label",title);
     marker.style.top=100*first.offsetTop/height+"%";
     marker.style.height=100*(last.offsetTop+last.offsetHeight-first.offsetTop)/height+"%";
     marker.onclick=()=>kind==="conversation"?jump(first):first.scrollIntoView({block:"center"});
     fragment.append(marker);
   }
   for(const first of document.querySelectorAll("main>.add,main>.del")){
     const added=first.classList.contains("add"),kind=added?"add":"del";
     if(first.previousElementSibling?.classList.contains(kind))continue;
     let last=first;
     while(last.nextElementSibling?.classList.contains(kind))last=last.nextElementSibling;
     mark(first,last,added?"added":"removed",(added?"Added":"Removed")+" lines near "+first.querySelector(added?"span:nth-child(2)":"span").textContent);
   }
   for(const thread of threads)mark(thread,thread,"conversation",thread.querySelector("summary").firstChild.textContent);
   rail.replaceChildren(viewport,fragment);
 }
 new ResizeObserver(overview).observe(document.body);
 window.addEventListener("resize",overview);
 window.addEventListener("scroll",position,{passive:true});
 </script></body></html>`;
}
