import type { ShowNotice } from "../../notice-duration";
import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { evaluateModelFit, type ContextMode, type HardwareProfile } from "../../inference/fit";
import {
  buildModelSpecFromHfFile,
  listRepoGgufFiles,
  searchHuggingFaceGgufRepos,
  type HfGgufFile,
  type HfRepoSummary,
} from "../../inference/hf-search";
import { tr, type I18nKey, type Locale } from "../../i18n";
import type { ModelSpec } from "../../inference/models";

export interface HfHubSearchCardProps {
  locale: () => Locale;
  contextMode: () => ContextMode;
  hardware: () => HardwareProfile;
  onAddHfModel?: (spec: ModelSpec) => void;
  onDownloadModel: (spec: ModelSpec) => void;
  onNotice: ShowNotice;
}

export function HfHubSearchCard(props: HfHubSearchCardProps) {
  const hfQuery = signal<string>("");
  const hfSearching = signal<boolean>(false);
  const hfRepos = signal<HfRepoSummary[]>([]);
  const hfExpandedRepo = signal<string | null>(null);
  const hfFiles = signal<HfGgufFile[]>([]);
  const hfLoadingFiles = signal<boolean>(false);

  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  const handleSearchHf = async () => {
    const q = hfQuery().trim();
    if (!q) return;
    hfSearching.set(true);
    hfExpandedRepo.set(null);
    hfFiles.set([]);
    try {
      const repos = await searchHuggingFaceGgufRepos(q, 6);
      hfRepos.set(repos);
      if (repos.length === 0) {
        props.onNotice(L("hf.noRepos"));
      }
    } catch (err) {
      props.onNotice(`HF: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      hfSearching.set(false);
    }
  };

  const handleToggleHfRepo = async (repoId: string) => {
    if (hfExpandedRepo() === repoId) {
      hfExpandedRepo.set(null);
      hfFiles.set([]);
      return;
    }
    hfExpandedRepo.set(repoId);
    hfFiles.set([]);
    hfLoadingFiles.set(true);
    try {
      const files = await listRepoGgufFiles(repoId);
      if (hfExpandedRepo() !== repoId) return;
      hfFiles.set(files.slice(0, 10));
    } catch (err) {
      if (hfExpandedRepo() !== repoId) return;
      props.onNotice(`HF: ${err instanceof Error ? err.message : String(err)}`, true);
      hfFiles.set([]);
    } finally {
      if (hfExpandedRepo() === repoId) hfLoadingFiles.set(false);
    }
  };

  return (
    <View class="rounded-2xl bg-secondary p-4 flex-col gap-2">
      <Text class="text-sm font-medium text-foreground">{L("hf.title")}</Text>
      <View class="flex-row gap-2">
        <Input
          class="flex-1 px-2.5 py-1.5 rounded-lg bg-background border border-border text-xs text-foreground placeholder:text-muted-foreground"
          placeholder={L("hf.placeholder")}
          value={hfQuery()}
          onChange={(e) => hfQuery.set(e.value)}
          onSubmit={() => void handleSearchHf()}
        />
        <View
          role="button"
          class="px-3 py-1.5 rounded-lg bg-primary justify-center active:scale-95"
          onPress={() => void handleSearchHf()}
        >
          <Text class="text-xs font-medium text-primary-foreground">
            {hfSearching() ? "…" : L("hf.searchBtn")}
          </Text>
        </View>
      </View>
      <If when={hfRepos().length > 0}>
        <View class="flex-col border-t border-border/70 pt-1">
          <Each of={hfRepos()} key={(r) => r.id}>
            {(repo) => {
              const open = () => hfExpandedRepo() === repo().id;
              return (
                <View class="py-1.5 border-b border-border/50 flex-col gap-1">
                  <View
                    role="button"
                    class="flex-row items-center justify-between gap-2"
                    onPress={() => void handleToggleHfRepo(repo().id)}
                  >
                    <Text
                      class="text-xs font-medium text-foreground flex-1"
                      style={{ numberOfLines: 1 }}
                    >
                      {repo().id}
                    </Text>
                    <Text class="text-xs text-muted-foreground">
                      ↓ {repo().downloads.toLocaleString()} {open() ? "▲" : "▼"}
                    </Text>
                  </View>
                  <If when={open()}>
                    <View class="pl-2 pt-1 flex-col gap-1">
                      <If when={hfLoadingFiles()}>
                        <Text class="text-xs text-muted-foreground">{L("hf.loadingQuants")}</Text>
                      </If>
                      <Each of={hfFiles()} key={(f) => f.fileName}>
                        {(file) => {
                          const fit = () =>
                            evaluateModelFit(
                              file().sizeGb,
                              props.contextMode(),
                              props.hardware().usableBudgetGb,
                            );
                          const fitLabel = () => {
                            const f = fit();
                            const key =
                              f.status === "fits"
                                ? "hf.fitFits"
                                : f.status === "tight"
                                  ? "hf.fitTight"
                                  : "hf.fitSwap";
                            return L(key, { gb: f.neededGb });
                          };
                          return (
                            <View class="flex-row items-center justify-between gap-2 py-1">
                              <View class="flex-1 min-w-0">
                                <Text class="text-xs text-foreground" style={{ numberOfLines: 1 }}>
                                  {file().quant} · {file().sizeGb} GB ({fitLabel()})
                                </Text>
                                <Text
                                  class="text-xs text-muted-foreground"
                                  style={{ numberOfLines: 1 }}
                                >
                                  {file().fileName}
                                </Text>
                              </View>
                              <View
                                role="button"
                                class="px-2.5 py-1 rounded-md bg-muted hover:bg-muted/80 active:scale-95"
                                onPress={() => {
                                  const spec = buildModelSpecFromHfFile(file());
                                  if (props.onAddHfModel) props.onAddHfModel(spec);
                                  else props.onDownloadModel(spec);
                                }}
                              >
                                <Text class="text-xs font-medium text-foreground">
                                  {L("hf.addDownload")}
                                </Text>
                              </View>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}
