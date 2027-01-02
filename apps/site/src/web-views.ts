import { escapeHtml, renderMarkdown } from "./web-markdown";
import {
  WEB_PROVIDERS,
  getActiveEndpointLabel,
  getProviderPreset,
  isValidHttpUrl,
  type WebAttachment,
  type WebMessage,
  type WebSettings,
  type WebThread,
} from "./web-providers";
import { isBeingWritten } from "./web-answer";
import { WEB_COPY as COPY, WEB_ICONS as ICONS, type WebLang as Lang } from "./web-copy";

export type SettingsTab = "cloud" | "general";

export interface CmdEntry {
  kind: "action" | "link" | "thread";
  id: string;
  label: string;
  meta: string;
  href?: string;
}

export function renderAssistantInnerHtml(
  msg: WebMessage,
  isLive: boolean,
  lang: Lang,
  isLastInActiveThread: boolean,
): string {
  const dict = COPY[lang];
  const parts: string[] = [];
  if (msg.reasoning) {
    parts.push(
      `<details class="thinking-box"${isLive && !msg.content ? " open" : ""}><summary>${
        isLive && !msg.content ? escapeHtml(dict.thinkingLive) : escapeHtml(dict.thinking)
      }</summary><div class="thinking-content">${escapeHtml(msg.reasoning)}</div></details>`,
    );
  }
  if (msg.content) {
    const rendered = renderMarkdown(msg.content, dict.copy);
    parts.push(isLive ? `${rendered}<span class="stream-caret" aria-hidden="true"></span>` : rendered);
  } else if (isLive) {
    parts.push(`<span class="stream-caret" aria-hidden="true"></span>`);
  }
  if (msg.error) {
    parts.push(
      `<div class="msg-error"><div>${escapeHtml(msg.error)}</div><div class="msg-error-actions">${
        isLastInActiveThread && !isLive
          ? `<button type="button" class="btn-quiet-sm" data-action="regenerate">${escapeHtml(dict.regenerate)}</button>`
          : ""
      }<button type="button" class="btn-quiet-sm" data-action="open-settings-cloud">${escapeHtml(
        dict.previewBtnKey,
      )}</button></div></div>`,
    );
  }
  if (msg.incomplete && !isLive) {
    const canContinue = msg.incomplete === "cut-off" && !msg.isPreview && isLastInActiveThread;
    parts.push(
      `<div class="cut-note"><span>${escapeHtml(msg.incomplete === "refused" ? dict.refused : dict.cutOff)}</span>${
        canContinue
          ? `<button type="button" class="btn-quiet-sm" data-action="continue">${escapeHtml(dict.continueBtn)}</button>`
          : ""
      }</div>`,
    );
  }
  if (msg.isPreview && !isLive && !msg.error) {
    parts.push(
      `<div class="preview-cta-row"><button type="button" class="btn-ink-sm" data-action="open-settings-cloud">${escapeHtml(
        dict.previewBtnKey,
      )}</button><a class="btn-quiet-sm" href="/download">${escapeHtml(dict.previewBtnApp)}</a></div>`,
    );
  }
  return parts.join("");
}

export function renderModelPopoverHtml(
  settings: WebSettings,
  lang: Lang,
  modelMenuOpen: boolean,
): string {
  const dict = COPY[lang];
  const rows: string[] = [];

  rows.push(`<div class="pop-section">${escapeHtml(dict.popCloudHeader)}</div>`);
  let hasAnyKey = false;
  for (const p of WEB_PROVIDERS) {
    const key = (settings.keys[p.id] ?? "").trim();
    const isCustomReady = Boolean(isValidHttpUrl(settings.customBaseUrl.trim()) && settings.customModel.trim());
    if (p.id === "custom" ? !isCustomReady : !key) continue;
    hasAnyKey = true;
    const currentModel = settings.model.trim();
    const typedModel =
      settings.providerId === p.id && currentModel && !p.models.includes(currentModel)
        ? [currentModel]
        : [];
    const modelList = p.id === "custom" ? [settings.customModel.trim()] : [...typedModel, ...p.models];
    for (const m of modelList) {
      const selected =
        settings.providerId === p.id &&
        (p.id === "custom" ? true : settings.model === m);
      const shortName = m.includes("/") ? m.split("/").pop() ?? m : m;
      rows.push(
        `<button type="button" class="pop-item${
          selected ? " selected" : ""
        }" data-select-model="${p.id}" data-model-name="${escapeHtml(m)}"><span class="pop-item-left"><span class="status-dot ${
          selected ? "ready" : "preview"
        }"></span><span class="pop-item-name">${escapeHtml(shortName)}</span></span><span class="pop-badge">${escapeHtml(
          p.label,
        )}</span></button>`,
      );
    }
  }
  rows.push(
    `<button type="button" class="pop-item" data-action="open-settings-cloud"><span class="pop-item-left">${
      !hasAnyKey ? `<span class="status-dot preview"></span>` : ""
    }<span class="pop-item-name" style="color:${
      hasAnyKey ? "var(--fg-muted)" : "var(--fg)"
    }">${escapeHtml(dict.popConfigure)}</span></span>${!hasAnyKey ? `<span class="pop-badge">BYOK</span>` : ""}</button>`,
  );

  rows.push(`<div class="pop-sep"></div>`);
  rows.push(
    `<a class="pop-native-link" href="/download"><span>${escapeHtml(dict.popNativeApp)}</span></a>`,
  );

  return `<div class="model-popover${modelMenuOpen ? " open" : ""}" id="model-popover">${rows.join("")}</div>`;
}

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const isSafeImageDataUrl = (url?: string): url is string => Boolean(url && SAFE_IMAGE_DATA_URL_RE.test(url));

export function renderComposerHtml(opts: {
  settings: WebSettings;
  lang: Lang;
  draft: string;
  attachments: readonly WebAttachment[];
  modelMenuOpen: boolean;
  isLive: boolean;
}): string {
  const { settings, lang, draft, attachments, modelMenuOpen, isLive } = opts;
  const dict = COPY[lang];
  const ep = getActiveEndpointLabel(settings, lang);
  const canSend = Boolean(draft.trim() || attachments.length > 0);
  const chipsHtml =
    attachments.length > 0
      ? `<div class="composer-chips">${attachments
          .map(
            (a) =>
              `<span class="composer-chip">${
                a.kind === "image" && isSafeImageDataUrl(a.dataUrl)
                  ? `<img src="${escapeHtml(a.dataUrl)}" alt="" />`
                  : ""
              }<span>${escapeHtml(a.name)}</span><button type="button" data-remove-att="${escapeHtml(a.id)}" aria-label="${escapeHtml(dict.remove)}">×</button></span>`,
          )
          .join("")}</div>`
      : "";

  return `<div class="composer-card" id="composer-card">
    ${renderModelPopoverHtml(settings, lang, modelMenuOpen)}
    ${chipsHtml}
    <textarea id="composer-ta" class="composer-textarea" rows="1" aria-label="${escapeHtml(
      dict.placeholder,
    )}" placeholder="${escapeHtml(
      dict.placeholder,
    )}">${escapeHtml(draft)}</textarea>
    <input id="file-picker" type="file" multiple accept="image/*,.txt,.md,.json,.ts,.tsx,.js,.py,.rs,.go,.css,.html,.csv,.log" hidden />
    <div class="composer-bar">
      <div class="composer-bar-left">
        <button type="button" class="composer-plus" data-action="attach" title="${escapeHtml(
          dict.attachTooltip,
        )}" aria-label="${escapeHtml(dict.attachTooltip)}">${ICONS.plus}</button>
        <button type="button" class="model-pill${
          modelMenuOpen ? " open" : ""
        }" data-action="toggle-model-menu" aria-expanded="${modelMenuOpen}">
          <span class="status-dot ${ep.tone}"></span>
          <span class="model-pill-text">${escapeHtml(ep.label)}</span>
          ${ICONS.chevronDown}
        </button>
      </div>
      <button type="button" class="composer-send${
        isLive ? " streaming" : canSend ? " ready" : ""
      }" data-action="${isLive ? "stop" : "send"}" aria-label="${escapeHtml(
        isLive ? dict.stop : dict.send,
      )}">${isLive ? ICONS.stop : ICONS.arrowUp}</button>
    </div>
  </div>`;
}

export function renderSettingsModalHtml(
  settings: WebSettings,
  lang: Lang,
  settingsOpen: boolean,
  settingsTab: SettingsTab,
): string {
  if (!settingsOpen) return "";
  const dict = COPY[lang];
  const preset = getProviderPreset(settings.providerId);
  const currentKey = settings.keys[settings.providerId] ?? "";

  let tabBody = "";
  if (settingsTab === "cloud") {
    const providerPills = WEB_PROVIDERS.map(
      (p) =>
        `<button type="button" class="provider-pill${
          settings.providerId === p.id ? " active" : ""
        }" data-settings-provider="${p.id}">${escapeHtml(p.label)}</button>`,
    ).join("");

    const modelSelector =
      settings.providerId === "custom"
        ? `<div>
            <label class="field-label" for="set-custom-url">${escapeHtml(dict.customBaseLabel)}</label>
            <input id="set-custom-url" class="field-input field-mono" type="url" placeholder="https://api.example.com/v1" value="${escapeHtml(
              settings.customBaseUrl,
            )}" />
          </div>
          <div>
            <label class="field-label" for="set-custom-model">${escapeHtml(dict.customModelLabel)}</label>
            <input id="set-custom-model" class="field-input field-mono" type="text" value="${escapeHtml(
              settings.customModel,
            )}" />
          </div>`
        : `<div>
            <label class="field-label" for="set-model">${escapeHtml(dict.modelLabel)}</label>
            <input id="set-model" class="field-input field-mono" type="text" autocomplete="off" spellcheck="false" placeholder="${escapeHtml(
              preset.defaultModel,
            )}" value="${escapeHtml(settings.model)}" />
            <p class="field-help">${escapeHtml(dict.modelHelp)}</p>
            <div class="provider-pills model-pills">
              ${preset.models
                .map(
                  (m) =>
                    `<button type="button" class="provider-pill field-mono" data-fill-model="${escapeHtml(m)}">${escapeHtml(
                      m,
                    )}</button>`,
                )
                .join("")}
            </div>
          </div>`;

    tabBody = `
      <div>
        <span class="field-label">${escapeHtml(dict.providerLabel)}</span>
        <div class="provider-pills">${providerPills}</div>
        <p class="field-help">${escapeHtml(
          lang === "zh" ? preset.corsNoteZh ?? "" : preset.corsNoteEn ?? "",
        )}</p>
      </div>
      ${
        preset.supportsOAuth
          ? `<div class="row-actions">
              <button type="button" class="btn-ink-sm" data-action="openrouter-oauth">${escapeHtml(
                dict.orOAuthBtn,
              )}</button>
            </div>`
          : ""
      }
      <div>
        <label class="field-label" for="set-api-key">${escapeHtml(dict.apiKeyLabel)}</label>
        <div class="key-input-wrap">
          <input id="set-api-key" class="field-input field-mono" type="password" autocomplete="off" placeholder="${escapeHtml(
            preset.keyPlaceholder,
          )}" value="${escapeHtml(currentKey)}" />
          <button type="button" class="key-vis-btn" data-action="toggle-api-key-vis" aria-label="${escapeHtml(
            lang === "zh" ? "显示或隐藏密钥" : "Show or hide key",
          )}">${escapeHtml(lang === "zh" ? "显示" : "Show")}</button>
        </div>
        <label class="check-row"><input id="set-key-session" type="checkbox"${
          settings.keyStorage === "session" ? " checked" : ""
        } /><span>${escapeHtml(dict.keySessionLabel)}</span></label>
        <p class="field-help">${escapeHtml(dict.keySessionHelp)}</p>
      </div>
      ${modelSelector}
      <div class="privacy-box">${escapeHtml(dict.privacyNote)}</div>
      <div class="row-actions">
        <button type="button" class="btn-ink-sm" data-action="save-cloud">${escapeHtml(
          dict.saveBtn,
        )}</button>
      </div>`;
  } else {
    tabBody = `
      <div>
        <label class="field-label" for="set-sys-prompt">${escapeHtml(dict.sysPromptLabel)}</label>
        <textarea id="set-sys-prompt" class="field-textarea" rows="3" placeholder="${escapeHtml(
          dict.sysPromptPlaceholder,
        )}">${escapeHtml(
          settings.systemPrompt,
        )}</textarea>
      </div>
      <div>
        <label class="field-label" for="set-temp">${escapeHtml(dict.tempLabel)}</label>
        <input id="set-temp" class="field-input field-mono" type="number" min="0" max="2" step="0.1" placeholder="${escapeHtml(
          dict.tempDefault,
        )}" value="${settings.temperature ?? ""}" />
        <p class="field-help">${escapeHtml(dict.tempHelp)}</p>
      </div>
      <div>
        <label class="check-row"><input id="set-thinking" type="checkbox"${
          settings.enableThinking ? " checked" : ""
        } /><span>${escapeHtml(lang === "zh" ? "启用深度思考 / 推理过程" : "Enable thinking / reasoning")}</span></label>
      </div>
      <div class="row-actions">
        <button type="button" class="btn-ink-sm" data-action="save-general">${escapeHtml(
          dict.saveBtn,
        )}</button>
        <button type="button" class="btn-quiet-sm" data-action="export-all">${escapeHtml(
          dict.exportAllBtn,
        )}</button>
        <button type="button" class="btn-quiet-sm" style="color:var(--danger)" data-action="clear-all">${escapeHtml(
          dict.clearAllBtn,
        )}</button>
      </div>`;
  }

  return `<div class="modal-overlay open" data-close-modal="settings">
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="${escapeHtml(dict.settingsTitle)}">
      <div class="modal-head">
        <h2 class="modal-title">${escapeHtml(dict.settingsTitle)}</h2>
        <button type="button" class="tb-icon-btn" data-action="close-modals" aria-label="${escapeHtml(dict.close)}">${ICONS.close}</button>
      </div>
      <div class="modal-tabs" role="tablist">
        <button type="button" role="tab" aria-selected="${settingsTab === "cloud"}" class="modal-tab${settingsTab === "cloud" ? " active" : ""}" data-settings-tab="cloud">${escapeHtml(dict.tabCloud)}</button>
        <button type="button" role="tab" aria-selected="${settingsTab === "general"}" class="modal-tab${settingsTab === "general" ? " active" : ""}" data-settings-tab="general">${escapeHtml(dict.tabGeneral)}</button>
      </div>
      <div class="modal-body">${tabBody}</div>
    </div>
  </div>`;
}

export function renderCmdRowsHtml(
  entries: readonly CmdEntry[],
  cmdActiveIdx: number,
  lang: Lang,
): string {
  const dict = COPY[lang];
  let hasActionHeader = false;
  let hasThreadHeader = false;
  return entries
    .map((entry, idx) => {
      let header = "";
      if (entry.kind !== "thread" && !hasActionHeader) {
        hasActionHeader = true;
        header = `<div class="pop-section">${escapeHtml(dict.cmdActions)}</div>`;
      } else if (entry.kind === "thread" && !hasThreadHeader) {
        hasThreadHeader = true;
        header = `<div class="pop-section">${escapeHtml(dict.cmdThreads)}</div>`;
      }
      const cls = `pop-item${idx === cmdActiveIdx ? " kb-active" : ""}`;
      if (entry.kind === "link" && entry.href) {
        return `${header}<a class="${cls}" href="${entry.href}"><span class="pop-item-name">${escapeHtml(
          entry.label,
        )}</span><span class="pop-badge">${escapeHtml(entry.meta)}</span></a>`;
      }
      return `${header}<button type="button" class="${cls}" data-cmd-idx="${idx}"><span class="pop-item-name">${escapeHtml(
        entry.label,
      )}</span>${entry.meta ? `<span class="sb-kbd">${escapeHtml(entry.meta)}</span>` : ""}</button>`;
    })
    .join("");
}

export function renderCmdModalHtml(opts: {
  cmdOpen: boolean;
  cmdQuery: string;
  entries: readonly CmdEntry[];
  cmdActiveIdx: number;
  lang: Lang;
}): string {
  if (!opts.cmdOpen) return "";
  const dict = COPY[opts.lang];
  const rowsHtml = renderCmdRowsHtml(opts.entries, opts.cmdActiveIdx, opts.lang);

  return `<div class="modal-overlay open" data-close-modal="cmd">
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="${escapeHtml(dict.cmdPaletteLabel)}">
      <input id="cmd-input" class="cmd-input" type="text" aria-label="${escapeHtml(
        dict.cmdPaletteLabel,
      )}" placeholder="${escapeHtml(
        dict.cmdPlaceholder,
      )}" value="${escapeHtml(opts.cmdQuery)}" autocomplete="off" />
      <div class="cmd-list">${rowsHtml}</div>
      <div class="cmd-foot">
        <span>${escapeHtml(dict.cmdHintNav)}</span>
        <span>${escapeHtml(dict.cmdHintRun)}</span>
        <span>${escapeHtml(dict.cmdHintEsc)}</span>
      </div>
    </div>
  </div>`;
}

export function renderThreadListHtml(
  grouped: ReadonlyArray<{ label: string; items: WebThread[] }>,
  activeThreadId: string,
  lang: Lang,
): string {
  const dict = COPY[lang];
  return grouped.length === 0
    ? `<div class="sb-empty">${escapeHtml(dict.emptySidebar)}</div>`
    : grouped
        .map(
          (g) =>
            `<div class="sb-group-label">${escapeHtml(g.label)}</div>` +
            g.items
              .map(
                (t) =>
                  `<div class="sb-thread-row${
                    t.id === activeThreadId ? " active" : ""
                  }">
                      <button type="button" class="sb-thread-select" data-select-thread="${escapeHtml(t.id)}">
                        <span class="sb-thread-title">${escapeHtml(t.title)}</span>
                      </button>
                      <span class="sb-thread-tools">
                        <button type="button" class="sb-mini-btn" data-export-thread="${escapeHtml(t.id)}" title="${escapeHtml(
                          dict.exportMd,
                        )}" aria-label="${escapeHtml(dict.exportMd)}">${ICONS.download}</button>
                        <button type="button" class="sb-mini-btn" data-delete-thread="${escapeHtml(t.id)}" title="${escapeHtml(
                          dict.delete,
                        )}" aria-label="${escapeHtml(dict.delete)}">${
                          ICONS.trash
                        }</button>
                      </span>
                    </div>`,
              )
              .join(""),
        )
        .join("");
}

export function renderFeedHtml(
  thread: WebThread,
  liveMsgId: string | undefined,
  lang: Lang,
): string {
  const dict = COPY[lang];
  return `<div class="msg-feed">
    ${thread.messages
      .map((m, idx) => {
        if (m.role === "user") {
          const attHtml = m.attachments?.length
            ? `<div class="msg-attachments">${m.attachments
                .map((a) =>
                  a.kind === "image" && isSafeImageDataUrl(a.dataUrl)
                    ? `<img class="msg-att-img" src="${escapeHtml(a.dataUrl)}" alt="${escapeHtml(a.name)}" />`
                    : `<span class="msg-att-file">${escapeHtml(a.name)}</span>`,
                )
                .join("")}</div>`
            : "";
          const bubbleHtml = m.content ? `<div class="msg-user-bubble">${escapeHtml(m.content)}</div>` : "";
          const userMetaHtml = m.content
            ? `<div class="msg-meta-bar"><button type="button" class="msg-action-btn" data-copy-msg="${escapeHtml(
                m.id,
              )}">${ICONS.copy}<span>${escapeHtml(dict.copy)}</span></button></div>`
            : "";
          return `<div class="msg-row user">${attHtml}${bubbleHtml}${userMetaHtml}</div>`;
        }
        const isLive = liveMsgId === m.id || isBeingWritten(m);
        const isLast = idx === thread.messages.length - 1;
        return `<div class="msg-row assistant">
          <div class="msg-assistant-body" id="msg-body-${escapeHtml(m.id)}">${renderAssistantInnerHtml(
            m,
            isLive,
            lang,
            isLast,
          )}</div>
          ${
            !isLive
              ? `<div class="msg-meta-bar">
                  <button type="button" class="msg-action-btn" data-copy-msg="${escapeHtml(m.id)}">${ICONS.copy}<span>${escapeHtml(
                    dict.copy,
                  )}</span></button>
                  ${
                    isLast
                      ? `<button type="button" class="msg-action-btn" data-action="regenerate">${ICONS.refresh}<span>${escapeHtml(
                          dict.regenerate,
                        )}</span></button>`
                      : ""
                  }
                  ${m.model ? `<span class="msg-model-tag">${escapeHtml(m.model)}</span>` : ""}
                </div>`
              : ""
          }
        </div>`;
      })
      .join("")}
  </div>`;
}
