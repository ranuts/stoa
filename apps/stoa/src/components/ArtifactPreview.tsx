import { colorScheme, computed, signal, WebView, type JSX } from "nsh";
import { buildArtifactThemeStyleTag } from "../artifact-skill";
import type { ArtifactItem } from "../types";

/** Without it a phone lays the page out as wide as a desktop and shows it tiny. A page's own comes later and wins. */
const VIEWPORT_TAG = `<meta name="viewport" content="width=device-width,initial-scale=1">`;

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

const ARTIFACT_ERROR_SHIM = `<script>window.addEventListener("error",function(e){var d=document.createElement("div");d.style.cssText="position:fixed;bottom:8px;left:8px;right:8px;padding:8px 12px;border-radius:8px;background:#fef2f2;color:#b91c1c;border:1px solid #fecaca;font:12px/1.4 -apple-system,monospace;z-index:99999";d.textContent="Runtime error: "+(e.message||e.error);document.body&&document.body.appendChild(d);});</script>`;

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
export function buildArtifactPreviewHtml(art: ArtifactItem, dark: boolean): string {
  const isMermaid = (art.lang || "").toLowerCase() === "mermaid";
  const csp = isMermaid ? MERMAID_ARTIFACT_CSP : ARTIFACT_BASE_CSP;
  const page = artifactPage(art, dark).replace(/^\s*<!doctype[^>]*>/i, "");
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">${page}`;
}

function escapeArtifactHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function artifactPage(art: ArtifactItem, dark: boolean): string {
  const lang = (art.lang || "").toLowerCase();
  const title = (art.title || "").toLowerCase();
  const bg = dark ? "#0e0e11" : "#fbfbfa";
  const fg = dark ? "#f0f0f2" : "#141416";
  const themeTag = `${VIEWPORT_TAG}${buildArtifactThemeStyleTag(dark)}`;
  if (lang === "html" || lang === "htm" || (!lang && title.endsWith(".html"))) {
    let html = art.content;
    if (html.includes("<head>")) {
      html = html.replace("<head>", `<head>${themeTag}`);
    } else if (html.includes("<html>")) {
      html = html.replace("<html>", `<html><head>${themeTag}</head>`);
    } else {
      html = `<!doctype html><html><head><meta charset="utf-8">${themeTag}</head><body>${html}</body></html>`;
    }
    if (html.includes("</body>")) {
      return html.replace("</body>", `${ARTIFACT_ERROR_SHIM}</body>`);
    }
    return `${html}${ARTIFACT_ERROR_SHIM}`;
  }
  if (lang === "svg" || (!lang && title.endsWith(".svg"))) {
    return `<!doctype html><html><head><meta charset="utf-8">${themeTag}<style>html,body{margin:0;padding:16px;background:${bg};color:${fg};display:flex;align-items:center;justify-content:center;min-height:100vh;box-sizing:border-box;}svg{max-width:100%;height:auto;}</style></head><body>${art.content}</body></html>`;
  }
  if (lang === "mermaid") {
    const escaped = escapeArtifactHtml(art.content);
    return `<!doctype html><html><head><meta charset="utf-8">${themeTag}<script src="https://cdn.jsdelivr.net/npm/mermaid@11.17.2/dist/mermaid.min.js" integrity="sha384-EOXBFmc3gx5mb+vn0vPvvGqACToJD24hhacX5Yx+8NUUQrHIle/Qi5Bg9o3zKwW2" crossorigin="anonymous"></script><style>html,body{margin:0;padding:16px;background:${bg};color:${fg};font-family:-apple-system,sans-serif;}.mermaid{display:flex;justify-content:center;}</style></head><body><div class="mermaid">${escaped}</div><script>mermaid.initialize({startOnLoad:true,theme:"${dark ? "dark" : "default"}"});</script>${ARTIFACT_ERROR_SHIM}</body></html>`;
  }
  return `<!doctype html><html><head><meta charset="utf-8">${themeTag}</head><body style="background:${bg};color:${fg};font-family:monospace;white-space:pre-wrap;padding:16px;">${escapeArtifactHtml(art.content)}</body></html>`;
}

/** The page an artifact draws, apart from the app; a native web view refuses to open other sites in its place. */
export function ArtifactPreview(props: { artifact: () => ArtifactItem; fallback: () => JSX.Element }) {
  const isAvailable = signal<boolean | null>(null);
  void WebView.available().then(
    (ok) => isAvailable.set(ok),
    () => isAvailable.set(false),
  );
  const html = computed(() => buildArtifactPreviewHtml(props.artifact(), colorScheme() === "dark"));
  return (
    <If when={isAvailable() !== false} else={props.fallback()}>
      <If when={isAvailable()}>
        <WebView
          class="flex-1 w-full"
          html={html()}
          allowNavigation={[]}
          incognito
          onError={(e) => {
            // A refused link is reported here too, and leaves the page as it is
            if (e.code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM") isAvailable.set(false);
          }}
        />
      </If>
    </If>
  );
}
