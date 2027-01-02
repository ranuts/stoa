import { colorScheme, computed, effect, signal, Text, View, WebView, type JSX, type WebViewRef } from "nsh";
import { buildArtifactThemeStyleTag } from "../artifact-skill";
import type { ArtifactItem } from "../types";

/** Without it a phone lays the page out as wide as a desktop and shows it tiny. A page's own comes later and wins. */
const VIEWPORT_TAG = `<meta name="viewport" content="width=device-width,initial-scale=1">`;

const MAX_ARTIFACT_FEEDBACK_CHARS = 2000;
const ARTIFACT_FEEDBACK_COOLDOWN_MS = 1200;

export function isPreviewableArtifact(art: ArtifactItem | null): boolean {
  if (!art) return false;
  const lang = (art.lang || "").toLowerCase();
  const title = (art.title || "").toLowerCase();
  return (
    lang === "html" ||
    lang === "htm" ||
    lang === "svg" ||
    lang === "mermaid" ||
    title.endsWith(".html") ||
    title.endsWith(".svg")
  );
}

function makeArtifactNonce(): string {
  try {
    if (typeof globalThis.crypto?.getRandomValues === "function") {
      const bytes = new Uint8Array(8);
      globalThis.crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch {
    // fallback below
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Runtime error banner + Artideck-inspired bidirectional `window.stoa` feedback bridge
 * (scoped by a per-render nonce and user-activation gate) and toggleable Pin-Comment overlay.
 */
function buildArtifactBridgeShim(nonce: string): string {
  const safeNonce = JSON.stringify(nonce);
  return `<script>(function(){
var __n=${safeNonce};
window.addEventListener("error",function(e){var d=document.createElement("div");d.style.cssText="position:fixed;bottom:8px;left:8px;right:8px;padding:8px 12px;border-radius:8px;background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;font:12px/1.4 -apple-system,monospace;z-index:99999";d.textContent="Runtime error: "+(e.message||e.error);document.body&&document.body.appendChild(d);});
function post(obj){try{if(navigator.userActivation&&!navigator.userActivation.isActive)return false;if(window.nsh&&typeof window.nsh.postMessage==="function"){window.nsh.postMessage(JSON.stringify(Object.assign({__stoa_artifact:true,__nonce:__n},obj)));return true;}}catch(_){}return false;}
var api=Object.freeze({
  submit:function(text){return post({kind:"submit",text:String(text||"").slice(0,2000)});},
  pick:function(option,note){return post({kind:"pick",option:String(option||"").slice(0,500),note:String(note||"").slice(0,1500)});},
  comment:function(note,target){return post({kind:"comment",note:String(note||"").slice(0,1500),target:String(target||"").slice(0,300)});},
  verify:function(claim,passed,note){return post({kind:"verify",claim:String(claim||"").slice(0,500),passed:Boolean(passed),note:String(note||"").slice(0,1500)});}
});
try{Object.defineProperty(window,"stoa",{value:api,writable:false,configurable:false});}catch(_){window.stoa=api;}
var annotateOn=false,hoverBox=null,popover=null,pins=[],pinNodes=[],batchBar=null;
function clearPopover(){if(popover&&popover.parentNode)popover.parentNode.removeChild(popover);popover=null;}
function clearPins(){pinNodes.forEach(function(n){if(n&&n.parentNode)n.parentNode.removeChild(n);});pinNodes=[];pins=[];if(batchBar&&batchBar.parentNode)batchBar.parentNode.removeChild(batchBar);batchBar=null;}
function clearUi(){if(hoverBox&&hoverBox.parentNode)hoverBox.parentNode.removeChild(hoverBox);hoverBox=null;clearPopover();clearPins();}
function renderBatchBar(){if(pins.length===0){if(batchBar&&batchBar.parentNode)batchBar.parentNode.removeChild(batchBar);batchBar=null;return;}if(!batchBar){batchBar=document.createElement("div");batchBar.setAttribute("data-stoa-pin-ui","1");batchBar.style.cssText="position:fixed;left:50%;bottom:14px;transform:translateX(-50%);display:flex;align-items:center;gap:10px;padding:7px 12px;border-radius:999px;background:var(--card,#fff);color:var(--foreground,#111);border:1px solid var(--border,#e4e4e8);box-shadow:0 12px 32px rgba(0,0,0,0.18);z-index:99996;font:12px/1 -apple-system,system-ui,sans-serif;";document.body&&document.body.appendChild(batchBar);}batchBar.innerHTML="";var cnt=document.createElement("span");cnt.style.cssText="font-weight:500;font-variant-numeric:tabular-nums;";cnt.textContent=pins.length+(pins.length===1?" pin queued":" pins queued");var clr=document.createElement("button");clr.textContent="Clear";clr.style.cssText="padding:4px 8px;border-radius:6px;border:1px solid var(--border,#e4e4e8);background:transparent;color:var(--muted-foreground,#555);cursor:pointer;font:12px -apple-system,sans-serif;";clr.onclick=clearPins;var sendAll=document.createElement("button");sendAll.textContent="Send Review ("+pins.length+")";sendAll.style.cssText="padding:5px 11px;border-radius:999px;border:none;background:var(--primary,#111113);color:var(--primary-foreground,#fff);cursor:pointer;font:600 12px -apple-system,sans-serif;";sendAll.onclick=function(){var lines=pins.map(function(p,idx){return (idx+1)+". "+p.target+": "+p.note;});if(api.submit("Artifact review pins:\n"+lines.join("\n"))){clearPins();}};batchBar.appendChild(cnt);batchBar.appendChild(clr);batchBar.appendChild(sendAll);}
function addPinMarker(x,y,idx){var dot=document.createElement("div");dot.setAttribute("data-stoa-pin-ui","1");dot.style.cssText="position:fixed;left:"+x+"px;top:"+y+"px;width:22px;height:22px;border-radius:999px;background:var(--primary,#111113);color:var(--primary-foreground,#fff);font:600 11px/22px -apple-system,sans-serif;text-align:center;transform:translate(-50%,-50%);box-shadow:0 2px 8px rgba(0,0,0,0.24);z-index:99992;pointer-events:none;";dot.textContent=String(idx);document.body&&document.body.appendChild(dot);pinNodes.push(dot);}
function describeEl(el){if(!el||!el.tagName)return "page";var tag=el.tagName.toLowerCase();var id=el.id?"#"+el.id:"";var txt=(el.innerText||el.getAttribute("aria-label")||"").replace(/\\s+/g," ").trim().slice(0,80);return txt?tag+id+' ("'+txt+'")':tag+id;}
window.__stoaSetAnnotate=function(on){annotateOn=Boolean(on);if(document.documentElement)document.documentElement.style.cursor=annotateOn?"crosshair":"";if(!annotateOn)clearUi();};
document.addEventListener("mousemove",function(e){if(!annotateOn||popover)return;var el=e.target;if(!el||el.closest&&el.closest("[data-stoa-pin-ui]"))return;var r=el.getBoundingClientRect();if(!hoverBox){hoverBox=document.createElement("div");hoverBox.setAttribute("data-stoa-pin-ui","1");hoverBox.style.cssText="position:fixed;pointer-events:none;border:1.5px dashed var(--accent,#084ec0);background:rgba(10,108,255,0.06);border-radius:8px;z-index:99990;transition:transform 80ms cubic-bezier(0.2,0,0,1),opacity 80ms;";document.body&&document.body.appendChild(hoverBox);}if(hoverBox){hoverBox.style.left=r.left+"px";hoverBox.style.top=r.top+"px";hoverBox.style.width=r.width+"px";hoverBox.style.height=r.height+"px";}},true);
document.addEventListener("click",function(e){if(!annotateOn)return;if(e.target&&e.target.closest&&e.target.closest("[data-stoa-pin-ui]"))return;e.preventDefault();e.stopPropagation();var clickX=e.clientX,clickY=e.clientY;var targetDesc=describeEl(e.target);clearPopover();popover=document.createElement("div");popover.setAttribute("data-stoa-pin-ui","1");var left=Math.max(12,Math.min(window.innerWidth-288,clickX));var top=Math.max(12,Math.min(window.innerHeight-136,clickY+10));popover.style.cssText="position:fixed;left:"+left+"px;top:"+top+"px;width:276px;padding:10px;border-radius:12px;background:var(--card,#fff);color:var(--foreground,#111);border:1px solid var(--border,#e4e4e8);box-shadow:0 12px 32px rgba(0,0,0,0.2);z-index:99995;font:12px/1.4 -apple-system,system-ui,sans-serif;";
var label=document.createElement("div");label.style.cssText="font-weight:600;margin-bottom:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--muted-foreground,#555);";label.textContent="#"+(pins.length+1)+" · "+targetDesc;
var input=document.createElement("input");input.type="text";input.placeholder="Describe the change...";input.style.cssText="width:100%;box-sizing:border-box;padding:6px 8px;border-radius:8px;border:1px solid var(--border,#e4e4e8);background:var(--background,#fff);color:var(--foreground,#111);font:12px -apple-system,sans-serif;outline:none;";
var row=document.createElement("div");row.style.cssText="display:flex;justify-content:flex-end;gap:6px;margin-top:8px;";
var cancelBtn=document.createElement("button");cancelBtn.textContent="Cancel";cancelBtn.style.cssText="padding:4px 9px;border-radius:8px;border:1px solid var(--border,#e4e4e8);background:transparent;color:var(--foreground,#111);cursor:pointer;font:12px -apple-system,sans-serif;";
var addPinBtn=document.createElement("button");addPinBtn.textContent="Queue Pin";addPinBtn.style.cssText="padding:4px 9px;border-radius:8px;border:1px solid var(--border,#e4e4e8);background:var(--secondary,#f7f7f8);color:var(--foreground,#111);cursor:pointer;font:500 12px -apple-system,sans-serif;";
var sendBtn=document.createElement("button");sendBtn.textContent="Send";sendBtn.style.cssText="padding:4px 11px;border-radius:8px;border:none;background:var(--primary,#111113);color:var(--primary-foreground,#fff);cursor:pointer;font:600 12px -apple-system,sans-serif;";
function doQueue(){var note=input.value.trim();if(!note)return;pins.push({target:targetDesc,note:note});addPinMarker(clickX,clickY,pins.length);renderBatchBar();clearPopover();}
function doSend(){var note=input.value.trim();if(!note)return;if(pins.length>0){pins.push({target:targetDesc,note:note});var lines=pins.map(function(p,idx){return (idx+1)+". "+p.target+": "+p.note;});api.submit("Artifact review pins:\n"+lines.join("\n"));clearPins();}else{api.comment(note,targetDesc);}clearPopover();}
cancelBtn.onclick=clearPopover;addPinBtn.onclick=doQueue;sendBtn.onclick=doSend;input.onkeydown=function(ev){if(ev.key==="Enter"&&(ev.metaKey||ev.ctrlKey))doQueue();else if(ev.key==="Enter")doSend();if(ev.key==="Escape")clearPopover();};
row.appendChild(cancelBtn);row.appendChild(addPinBtn);row.appendChild(sendBtn);popover.appendChild(label);popover.appendChild(input);popover.appendChild(row);document.body&&document.body.appendChild(popover);input.focus();},true);
})();</script>`;
}

interface ArtifactFeedbackPayload {
  __stoa_artifact?: boolean;
  __nonce?: string;
  kind?: "submit" | "pick" | "comment" | "verify";
  text?: string;
  option?: string;
  note?: string;
  target?: string;
  claim?: string;
  passed?: boolean;
}

function capFeedback(msg: string): string {
  return msg.length > MAX_ARTIFACT_FEEDBACK_CHARS
    ? `${msg.slice(0, MAX_ARTIFACT_FEEDBACK_CHARS - 1)}…`
    : msg;
}

/**
 * Formats structured `window.stoa` / Pin-Comment feedback from an Artifact WebView
 * into a clean, actionable user message for the active conversation.
 */
export function formatArtifactFeedbackMessage(
  rawData: string,
  artifactTitle: string,
  expectedNonce?: string,
): string | null {
  try {
    const parsed = JSON.parse(rawData) as ArtifactFeedbackPayload;
    if (!parsed || !parsed.__stoa_artifact) return null;
    if (expectedNonce && parsed.__nonce !== expectedNonce) return null;
    const title = (artifactTitle.trim() || "Artifact").slice(0, 120);
    if (parsed.kind === "pick") {
      const opt = (parsed.option ?? "").trim();
      const note = (parsed.note ?? "").trim();
      if (!opt) return null;
      return capFeedback(
        note ? `[${title}] Selected: ${opt}\nNote: ${note}` : `[${title}] Selected: ${opt}`,
      );
    }
    if (parsed.kind === "comment") {
      const note = (parsed.note ?? "").trim();
      const target = (parsed.target ?? "").trim();
      if (!note) return null;
      return capFeedback(
        target ? `[${title}] Comment on ${target}: ${note}` : `[${title}] Comment: ${note}`,
      );
    }
    if (parsed.kind === "verify") {
      const claim = (parsed.claim ?? "").trim();
      const verdict = parsed.passed ? "PASS" : "REJECT";
      const note = (parsed.note ?? "").trim();
      if (!claim && !note) return null;
      return capFeedback(
        `[${title}] Verify ${verdict}${claim ? ` — ${claim}` : ""}${note ? `\nNote: ${note}` : ""}`,
      );
    }
    const text = (parsed.text ?? "").trim();
    return text ? capFeedback(`[${title}] ${text}`) : null;
  } catch {
    return null;
  }
}

const MERMAID_CDN_URL = "https://cdn.jsdelivr.net/npm/mermaid@11.17.2/dist/mermaid.min.js";
const ARTIFACT_BASE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "font-src data:",
  "img-src data: blob:",
  "media-src data: blob:",
  "worker-src blob:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");
const SVG_ARTIFACT_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "font-src data:",
  "img-src data: blob:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");
const MERMAID_ARTIFACT_CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' ${MERMAID_CDN_URL}`,
  "style-src 'unsafe-inline'",
  "font-src data:",
  "img-src data: blob:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** The rules come before anything of the artifact, or what stands above them would not be bound by them. */
export function buildArtifactPreviewHtml(art: ArtifactItem, dark: boolean, nonce?: string): string {
  const lang = (art.lang || "").toLowerCase();
  const title = (art.title || "").toLowerCase();
  const isMermaid = lang === "mermaid";
  const isSvg = lang === "svg" || (!lang && title.endsWith(".svg"));
  const csp = isMermaid ? MERMAID_ARTIFACT_CSP : isSvg ? SVG_ARTIFACT_CSP : ARTIFACT_BASE_CSP;
  const page = artifactPage(art, dark, nonce ?? "").replace(/^\s*<!doctype[^>]*>/i, "");
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">${page}`;
}

function escapeArtifactHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function artifactPage(art: ArtifactItem, dark: boolean, nonce: string): string {
  const lang = (art.lang || "").toLowerCase();
  const title = (art.title || "").toLowerCase();
  const bg = dark ? "#0a0a0b" : "#ffffff";
  const fg = dark ? "#ededef" : "#111113";
  const themeTag = `${VIEWPORT_TAG}${buildArtifactThemeStyleTag(dark)}`;
  const bridgeShim = buildArtifactBridgeShim(nonce);
  if (lang === "html" || lang === "htm" || (!lang && title.endsWith(".html"))) {
    let html = art.content;
    const headMatch = /<head\b[^>]*>/i.exec(html);
    if (headMatch) {
      const insertAt = headMatch.index + headMatch[0].length;
      html = `${html.slice(0, insertAt)}${themeTag}${bridgeShim}${html.slice(insertAt)}`;
      return html;
    }
    const htmlMatch = /<html\b[^>]*>/i.exec(html);
    if (htmlMatch) {
      const insertAt = htmlMatch.index + htmlMatch[0].length;
      return `${html.slice(0, insertAt)}<head>${themeTag}${bridgeShim}</head>${html.slice(insertAt)}`;
    }
    return `<!doctype html><html><head><meta charset="utf-8">${themeTag}${bridgeShim}</head><body>${html}</body></html>`;
  }
  if (lang === "svg" || (!lang && title.endsWith(".svg"))) {
    // SVG previews run with scripts completely disabled by SVG_ARTIFACT_CSP.
    return `<!doctype html><html><head><meta charset="utf-8">${themeTag}<style>html,body{margin:0;padding:16px;background:${bg};color:${fg};display:flex;align-items:center;justify-content:center;min-height:100vh;box-sizing:border-box;}svg{max-width:100%;height:auto;}</style></head><body>${art.content}</body></html>`;
  }
  if (lang === "mermaid") {
    const escaped = escapeArtifactHtml(art.content);
    return `<!doctype html><html><head><meta charset="utf-8">${themeTag}${bridgeShim}<script src="https://cdn.jsdelivr.net/npm/mermaid@11.17.2/dist/mermaid.min.js" integrity="sha384-EOXBFmc3gx5mb+vn0vPvvGqACToJD24hhacX5Yx+8NUUQrHIle/Qi5Bg9o3zKwW2" crossorigin="anonymous"></script><style>html,body{margin:0;padding:16px;background:${bg};color:${fg};font-family:-apple-system,sans-serif;}.mermaid{display:flex;justify-content:center;}</style></head><body><div class="mermaid">${escaped}</div><script>mermaid.initialize({startOnLoad:true,theme:"${dark ? "dark" : "default"}"});</script></body></html>`;
  }
  return `<!doctype html><html><head><meta charset="utf-8">${themeTag}${bridgeShim}</head><body style="background:${bg};color:${fg};font-family:monospace;white-space:pre-wrap;padding:16px;">${escapeArtifactHtml(art.content)}</body></html>`;
}

/**
 * Interactive Artifact WebView with strict CSP, nonce-authenticated `window.stoa`
 * Pick/Verify/Submit feedback bridge with explicit native user confirmation,
 * and toggleable Pin-Comment annotation mode.
 */
export function ArtifactPreview(props: {
  artifact: () => ArtifactItem;
  annotate?: () => boolean;
  onFeedback?: (message: string) => void;
  fallback: () => JSX.Element;
}) {
  const isAvailable = signal<boolean | null>(null);
  const pendingFeedback = signal<string | null>(null);
  let webRef: WebViewRef | undefined;
  let lastFeedbackAt = 0;

  void WebView.available().then(
    (ok) => isAvailable.set(ok),
    () => isAvailable.set(false),
  );
  const renderNonce = computed(() => {
    void props.artifact();
    void colorScheme();
    return makeArtifactNonce();
  });
  const html = computed(() => buildArtifactPreviewHtml(props.artifact(), colorScheme() === "dark", renderNonce()));

  effect(() => {
    // Clear any unconfirmed feedback when switching to a different artifact
    void props.artifact().title;
    void props.artifact().content;
    pendingFeedback.set(null);
  });

  effect(() => {
    const on = Boolean(props.annotate?.());
    try {
      webRef?.injectJavaScript(`window.__stoaSetAnnotate&&window.__stoaSetAnnotate(${on ? "true" : "false"});`);
    } catch {
      // WebView not loaded yet; synced in onLoad
    }
  });

  const confirmSend = () => {
    const msg = pendingFeedback();
    if (!msg) return;
    pendingFeedback.set(null);
    props.onFeedback?.(msg);
  };

  return (
    <If when={isAvailable() !== false} else={props.fallback()}>
      <If when={isAvailable()}>
        <View class="flex-1 flex-col w-full min-h-0">
          <If when={Boolean(pendingFeedback()) && Boolean(props.onFeedback)}>
            <View class="px-3 py-2 bg-secondary/95 border-b border-border flex-row items-center gap-2 shrink-0">
              <Text class="flex-1 text-xs text-foreground leading-4" style={{ numberOfLines: 2 }}>
                {pendingFeedback() ?? ""}
              </Text>
              <View
                role="button"
                class="h-7 px-2.5 rounded-lg bg-background border border-border hover:bg-muted items-center justify-center active:scale-95 shrink-0"
                onPress={() => pendingFeedback.set(null)}
              >
                <Text class="text-xs text-muted-foreground">Dismiss</Text>
              </View>
              <View
                role="button"
                class="h-7 px-2.5 rounded-lg bg-primary hover:opacity-90 items-center justify-center active:scale-95 shrink-0"
                onPress={confirmSend}
              >
                <Text class="text-xs font-medium text-primary-foreground">Send</Text>
              </View>
            </View>
          </If>
          <WebView
            ref={(r: WebViewRef) => {
              webRef = r;
            }}
            class="flex-1 w-full"
            html={html()}
            allowNavigation={[]}
            incognito
            onLoad={() => {
              const on = Boolean(props.annotate?.());
              if (on) {
                try {
                  webRef?.injectJavaScript("window.__stoaSetAnnotate&&window.__stoaSetAnnotate(true);");
                } catch {
                  // ignore
                }
              }
            }}
            onMessage={(e) => {
              if (!props.onFeedback) return;
              const now = Date.now();
              if (now - lastFeedbackAt < ARTIFACT_FEEDBACK_COOLDOWN_MS) return;
              const msg = formatArtifactFeedbackMessage(e.data, props.artifact().title, renderNonce());
              if (!msg) return;
              lastFeedbackAt = now;
              pendingFeedback.set(msg);
            }}
            onError={(e) => {
              // A refused link is reported here too, and leaves the page as it is
              if (e.code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM") isAvailable.set(false);
            }}
          />
        </View>
      </If>
    </If>
  );
}
