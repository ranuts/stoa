import { locale as nativeLocale } from "nsh";
import process from "process";
import enCatalog from "../locales/en.json";
import zhCatalog from "../locales/zh-CN.json";
import type { IconName } from "./components/Icon";
import type { ThemePreference } from "./theme";

/**
 * Declarative locale registry backed by `locales/*.json`.
 * To add a new language (e.g. Japanese or Traditional Chinese):
 *   1. Add `locales/ja.json` mirroring `locales/en.json`
 *   2. Register it in `CATALOGS` and `SUPPORTED_LOCALES` below
 * Zero component edits required; missing keys automatically fall back to `en`.
 */
export const CATALOGS = {
  en: enCatalog,
  zh: zhCatalog,
} as const;

export type Locale = keyof typeof CATALOGS;

export interface LocaleOption {
  code: Locale;
  nativeName: string;
}

export const SUPPORTED_LOCALES: readonly LocaleOption[] = [
  { code: "en", nativeName: "English" },
  { code: "zh", nativeName: "简体中文" },
] as const;

type DotPaths<T, Prefix extends string = ""> = T extends Record<string, unknown>
  ? {
      [K in keyof T & string]: T[K] extends Record<string, unknown>
        ? DotPaths<T[K], `${Prefix}${K}.`>
        : `${Prefix}${K}`;
    }[keyof T & string]
  : never;

export type I18nKey = DotPaths<typeof enCatalog>;

function flattenCatalog(
  obj: Record<string, unknown>,
  prefix = "",
  out: Record<string, string> = {},
): Record<string, string> {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      flattenCatalog(v as Record<string, unknown>, key, out);
    } else if (typeof v === "string") {
      out[key] = v;
    }
  }
  return out;
}

const FLAT_CATALOGS: Partial<Record<Locale, Record<string, string>>> = {};

function getFlatCatalog(locale: Locale): Record<string, string> {
  const cached = FLAT_CATALOGS[locale];
  if (cached) return cached;
  const built = flattenCatalog(CATALOGS[locale] as unknown as Record<string, unknown>);
  FLAT_CATALOGS[locale] = built;
  return built;
}

export function normalizeLocale(raw?: string | null): Locale {
  const lower = (raw ?? "").trim().toLowerCase();
  if (lower.startsWith("zh")) return "zh";
  if (lower in CATALOGS) return lower as Locale;
  return "en";
}

export function detectDefaultLocale(): Locale {
  const envLang = process.env.LANG || process.env.LC_ALL || "";
  if (envLang) return normalizeLocale(envLang);
  try {
    const sys = nativeLocale();
    if (sys) return normalizeLocale(sys);
  } catch {
    // Non-NSH runtime fallback
  }
  return "en";
}

/**
 * Type-safe message translator with `{{param}}` interpolation and automatic
 * fallback to `locales/en.json`. A `count` of 1 takes the text under `<key>_one`, where there is one.
 */
export function tr(
  locale: Locale,
  key: I18nKey,
  params?: Record<string, string | number>,
): string {
  const catalog = getFlatCatalog(locale in CATALOGS ? locale : "en");
  const one = params && Number(params.count) === 1 ? catalog[`${key}_one`] : undefined;
  const raw = one ?? catalog[key] ?? getFlatCatalog("en")[key] ?? key;
  if (!params) return raw;
  return raw.replace(/\{\{(\w+)\}\}|\{(\w+)\}/g, (match, k1: string | undefined, k2: string | undefined) => {
    const name = k1 ?? k2 ?? "";
    return params[name] !== undefined ? String(params[name]) : match;
  });
}

export function createTranslator(locale: Locale) {
  return (key: I18nKey, params?: Record<string, string | number>) => tr(locale, key, params);
}

export interface UiStrings {
  newThread: string;
  local: string;
  cloud: string;
  searchThreads: string;
  threads: string;
  themeLabel: (pref: ThemePreference) => string;
  models: string;
  engine: string;
  exportMd: string;
  thinkingOn: string;
  thinkingOff: string;
  send: string;
  stop: string;
  copy: string;
  copied: string;
  regenerate: string;
  hide: string;
  show: string;
  generatingLabel: string;
  welcomeTitle: string;
  selectModel: string;
  starterChips: Array<{ icon: IconName; label: string; prompt: string }>;
  moreModels: string;
  settingsLabel: string;
  notificationsLabel: string;
  quickAskTitle: string;
  quickAskPaste: string;
  quickAskPick: string;
  quickAskSend: string;
  done: string;
  budget: string;
  scanGgufs: string;
  running: string;
  cachedLocally: string;
  notCached: string;
  starting: string;
  start: string;
  connect: string;
  localServerUrl: string;
  cloudModel: string;
  cloudApiKey: string;
  checkUpdates: string;
  cancel: string;
  saveAndBranch: string;
  groupPinned: string;
  groupToday: string;
  groupYesterday: string;
  groupWeek: string;
  groupEarlier: string;
  pinThread: string;
  unpinThread: string;
  renameThread: string;
  deleteThread: string;
  importGguf: string;
  cancelDownload: string;
  workspaceFolder: string;
  chooseFolder: string;
  clearFolder: string;
  agentPreset: string;
  customSystemPrompt: string;
  queuedLabel: string;
  deny: string;
  dropFilesHint: string;
  webSearch: string;
  autoStartLabel: string;
  autoStartDesc: string;
}

/** Builds a structured UiStrings facade backed 100% by `locales/*.json`. */
export function getStrings(locale: Locale): UiStrings {
  const t = createTranslator(locale);
  return {
    newThread: t("common.newThread"),
    local: t("common.local"),
    cloud: t("common.cloud"),
    searchThreads: t("common.searchThreads"),
    threads: t("common.threads"),
    themeLabel: (p) =>
      p === "light" ? t("common.themeLight") : p === "dark" ? t("common.themeDark") : t("common.themeAuto"),
    models: t("common.models"),
    engine: t("common.engine"),
    exportMd: t("common.exportMd"),
    thinkingOn: t("common.thinking"),
    thinkingOff: t("common.thinking"),
    send: t("common.send"),
    stop: t("common.stop"),
    copy: t("common.copy"),
    copied: t("common.copied"),
    regenerate: t("common.regenerate"),
    hide: t("common.hide"),
    show: t("common.show"),
    generatingLabel: t("common.generatingLabel"),
    welcomeTitle: t("welcome.title"),
    selectModel: t("welcome.selectModel"),
    starterChips: [
      { icon: "pen-line", label: t("welcome.starterPolishLabel"), prompt: t("welcome.starterPolishPrompt") },
      { icon: "terminal", label: t("welcome.starterDebugLabel"), prompt: t("welcome.starterDebugPrompt") },
      { icon: "book-open", label: t("welcome.starterExplainLabel"), prompt: t("welcome.starterExplainPrompt") },
    ],
    moreModels: t("models.moreModels"),
    settingsLabel: t("settings.title"),
    notificationsLabel: t("notifications.title"),
    quickAskTitle: t("quickAsk.title"),
    quickAskPaste: t("quickAsk.paste"),
    quickAskPick: t("quickAsk.pick"),
    quickAskSend: t("quickAsk.send"),
    done: t("common.done"),
    budget: t("models.budget"),
    scanGgufs: t("models.scanGgufs"),
    running: t("common.running"),
    cachedLocally: t("models.cachedLocally"),
    notCached: t("models.notCached"),
    starting: t("common.starting"),
    start: t("common.start"),
    connect: t("common.connect"),
    localServerUrl: t("connectors.localServerUrl"),
    cloudModel: t("connectors.cloudModel"),
    cloudApiKey: t("connectors.cloudApiKey"),
    checkUpdates: t("settings.checkUpdatesFull"),
    cancel: t("common.cancel"),
    saveAndBranch: t("common.saveAndBranch"),
    groupPinned: t("sidebar.groupPinned"),
    groupToday: t("sidebar.groupToday"),
    groupYesterday: t("sidebar.groupYesterday"),
    groupWeek: t("sidebar.groupWeek"),
    groupEarlier: t("sidebar.groupEarlier"),
    pinThread: t("sidebar.pinThread"),
    unpinThread: t("sidebar.unpinThread"),
    renameThread: t("sidebar.renameThread"),
    deleteThread: t("sidebar.deleteThread"),
    importGguf: t("models.importGguf"),
    cancelDownload: t("models.cancelDownload"),
    workspaceFolder: t("settings.workspaceFolder"),
    chooseFolder: t("settings.chooseFolder"),
    clearFolder: t("settings.clearFolder"),
    agentPreset: t("settings.agentPreset"),
    customSystemPrompt: t("settings.customSystemPrompt"),
    queuedLabel: t("composer.queuedLabel"),
    deny: t("hitl.deny"),
    dropFilesHint: t("composer.dropFilesHint"),
    webSearch: t("composer.webSearch"),
    autoStartLabel: t("settings.autoStartLabel"),
    autoStartDesc: t("settings.autoStartDesc"),
  };
}
