import { Text, View } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { isMobilePlatform } from "../../platform";
import type { CloudProviderPreset } from "../../inference/cloud-presets";
import { checkProviderKey, keyCheckState, type KeyCheckState } from "./key-check";

/** More new characters at once than anyone types: the key was pasted, so it is whole. */
const PASTED_CHARS = 12;

const STATE_TEXT: Record<KeyCheckState, I18nKey> = {
  checking: "models.keyChecking",
  accepted: "models.keyAccepted",
  refused: "models.keyRefused",
  unknown: "models.keyUnknown",
};

export interface ProviderKeyFieldProps {
  locale: () => Locale;
  provider: () => CloudProviderPreset;
  providerName: () => string;
  baseUrl: () => string;
  /** Whether the user gave an address of their own. */
  hasOwnUrl: () => boolean;
  savedKey: () => string;
  fetching: () => boolean;
  onSaveKey: (key: string) => void;
  onFetchModels: () => void;
}

export function ProviderKeyField(props: ProviderKeyFieldProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const target = (key: string) => ({ providerId: props.provider().id, url: props.baseUrl(), key });
  const state = () => keyCheckState(target(props.savedKey()));
  const stateText = (): I18nKey => {
    const now = state();
    return now ? STATE_TEXT[now] : "models.keySaved";
  };

  const check = (key: string) => {
    // Without an address, a custom provider's key would go to the example's
    if (props.provider().isCustom && !props.hasOwnUrl()) return;
    void checkProviderKey(target(key));
  };

  return (
    <View class="flex-col gap-1">
      <Text class="text-xs font-medium text-muted-foreground">{L("models.apiKeyLabel")}</Text>
      <View class="flex-row items-center gap-2">
        <Input
          class={`flex-1 px-3 ${isMobilePlatform() ? "h-11" : "py-1.5"} rounded-lg bg-background border border-input text-xs text-foreground placeholder:text-muted-foreground`}
          placeholder={props.provider().keyPlaceholder}
          accessibilityLabel={`${props.providerName()} API key`}
          masked
          value={props.savedKey()}
          onChange={(e) => {
            const added = e.value.length - props.savedKey().length;
            props.onSaveKey(e.value);
            if (added >= PASTED_CHARS) check(e.value);
          }}
          onBlur={() => check(props.savedKey())}
          onSubmit={() => check(props.savedKey())}
        />
        <View
          role="button"
          class={`px-3 ${isMobilePlatform() ? "min-h-11 justify-center" : "py-1.5"} rounded-lg bg-background border border-border/80 hover:bg-muted/80 active:scale-95`}
          onPress={props.onFetchModels}
        >
          <Text class="text-xs font-medium text-foreground">
            {props.fetching() ? L("models.fetchingBtn") : L("models.fetchBtn")}
          </Text>
        </View>
      </View>
      <If when={Boolean(props.savedKey().trim())}>
        <Text class={`text-xs ${state() === "refused" ? "text-destructive" : "text-muted-foreground"}`}>
          {L(stateText(), { provider: props.providerName() })}
        </Text>
      </If>
    </View>
  );
}
