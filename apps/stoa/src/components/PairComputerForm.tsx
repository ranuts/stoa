import { Clipboard, type InputRef, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../i18n";
import { Icon } from "./Icon";

export interface PairComputerFormProps {
  locale: () => Locale;
  /** Whether the link was a pairing link. */
  onPairLink: (rawLink: string) => boolean;
  onPairByPin?: (hostOrIp: string, pin: string) => Promise<boolean>;
  onNotice: (msg: string) => void;
  /** Called once a way to connect was used. */
  onDone?: () => void;
  otherWaysOpen?: boolean;
}

const INPUT_CLASS =
  "w-full h-12 px-4 rounded-xl bg-background border border-border text-sm text-foreground placeholder:text-muted-foreground";
const SECONDARY_CLASS =
  "w-full h-12 rounded-xl bg-secondary border border-border items-center justify-center active:bg-muted transition-colors";

/** Connects this phone to a computer: by scanning its QR code first, everything else behind "other ways". */
export function PairComputerForm(props: PairComputerFormProps) {
  const L = (k: I18nKey) => tr(props.locale(), k);
  const otherWays = signal(props.otherWaysOpen ?? false);
  const linkInput = signal("");
  const isLinkWrong = signal(false);
  const hostInput = signal("");
  const pinInput = signal("");
  const pinError = signal<string | null>(null);
  const pinBusy = signal(false);
  let pinInputRef: InputRef | null = null;

  const pairLink = (raw: string) => {
    const isPaired = props.onPairLink(raw);
    isLinkWrong.set(!isPaired);
    linkInput.set(isPaired ? "" : raw);
    if (isPaired) props.onDone?.();
  };

  const pasteLink = () => {
    void Clipboard.readText()
      .catch(() => "")
      .then((raw) => {
        const text = (raw ?? "").trim();
        if (text) pairLink(text);
        else props.onNotice(L("settings.clipboardEmpty"));
      });
  };

  const submitLink = () => {
    const text = linkInput().trim();
    if (text) pairLink(text);
  };

  const submitPin = () => {
    if (pinBusy() || !props.onPairByPin) return;
    const host = hostInput().trim();
    if (!host) {
      const msg = L("mobileNav.pinIpMissing");
      pinError.set(msg);
      props.onNotice(msg);
      return;
    }
    // The code only works on the same network: a relay never sees pairing secrets
    if (/^https:\/\//i.test(host)) {
      const msg = L("mobileNav.pinRelayNotice");
      pinError.set(msg);
      props.onNotice(msg);
      return;
    }
    const cleanPin = pinInput().replace(/\D/g, "");
    if (cleanPin.length !== 6) {
      const msg = L("mobileNav.pinCodeInvalid");
      pinError.set(msg);
      props.onNotice(msg);
      return;
    }
    pinError.set(null);
    pinBusy.set(true);
    void props
      .onPairByPin(host, cleanPin)
      .then((ok) => {
        if (!ok) return;
        pinInput.set("");
        pinError.set(null);
        props.onDone?.();
      })
      .finally(() => pinBusy.set(false));
  };

  const step = (index: number, text: () => string) => (
    <View class="flex-row items-start gap-3">
      <View class="w-6 h-6 rounded-full bg-secondary items-center justify-center shrink-0">
        <Text class="text-xs font-medium text-foreground">{String(index)}</Text>
      </View>
      <Text class="flex-1 min-w-0 text-sm text-foreground leading-6">{text()}</Text>
    </View>
  );

  return (
    <View class="w-full flex-col gap-4">
      <Text class="text-base font-semibold text-foreground">{L("pairing.scanTitle")}</Text>
      <View class="flex-col gap-3">
        {step(1, () => L("pairing.scanStep1"))}
        {step(2, () => L("pairing.scanStep2"))}
      </View>

      <View
        role="button"
        accessibilityState={{ expanded: otherWays() }}
        class="min-h-11 flex-row items-center justify-between gap-2 border-t border-border/50 pt-2 active:opacity-70"
        onPress={() => otherWays.update((v) => !v)}
      >
        <Text class="text-sm text-muted-foreground">{L("pairing.otherWays")}</Text>
        <Icon name={otherWays() ? "chevron-down" : "chevron-right"} size={14} tone="muted" />
      </View>

      <If when={otherWays()}>
        <View class="flex-col gap-2.5">
          <Text class="text-sm font-medium text-foreground">{L("pairing.linkTitle")}</Text>
          <View role="button" class={SECONDARY_CLASS} onPress={pasteLink}>
            <Text class="text-sm font-medium text-foreground">{L("settings.mobilePastePair")}</Text>
          </View>
          <Input
            class={INPUT_CLASS}
            accessibilityLabel={L("pairing.linkTitle")}
            placeholder="stoa://pair?url=..."
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            value={linkInput()}
            onChange={(e) => {
              linkInput.set(e.value);
              isLinkWrong.set(false);
            }}
            onSubmit={submitLink}
          />
          <If when={isLinkWrong()}>
            <Text role="alert" class="px-1 text-xs leading-5 text-destructive">{L("remote.invalidPairLink")}</Text>
          </If>
          <If when={linkInput().trim() !== ""}>
            <View role="button" class={SECONDARY_CLASS} onPress={submitLink}>
              <Text class="text-sm font-medium text-foreground">{L("settings.mobilePairBtn")}</Text>
            </View>
          </If>
        </View>

        <If when={Boolean(props.onPairByPin)}>
          <View class="flex-col gap-2.5 pt-2">
            <Text class="text-sm font-medium text-foreground">{L("settings.pairPinLabel")}</Text>
            <Text class="text-xs text-muted-foreground leading-5">{L("pairing.pinWarning")}</Text>
            <Input
              class={INPUT_CLASS}
              accessibilityLabel={L("mobileNav.pinIpPlaceholder")}
              placeholder={L("mobileNav.pinIpPlaceholder")}
              keyboardType="numbers-and-punctuation"
              autoCapitalize="none"
              autoCorrect={false}
              value={hostInput()}
              onChange={(e) => {
                hostInput.set(e.value);
                pinError.set(null);
              }}
              onSubmit={() => pinInputRef?.focus()}
            />
            {/* Tactile 6-digit PIN slot visualizer synced with numeric input */}
            <View class="flex-row items-center gap-1.5">
              {[0, 1, 2, 3, 4, 5].map((slot) => {
                const digit = () => pinInput()[slot] ?? "";
                const activeSlot = () => pinInput().length === slot;
                return (
                  <View
                    class={`flex-1 h-12 rounded-xl border items-center justify-center ${
                      digit()
                        ? "bg-secondary border-foreground/40"
                        : activeSlot()
                          ? "bg-background border-accent"
                          : "bg-background border-border"
                    }`}
                  >
                    <Text class="text-base font-semibold text-foreground">
                      {digit() || "·"}
                    </Text>
                  </View>
                );
              })}
            </View>
            <Input
              ref={(el: InputRef) => {
                pinInputRef = el;
              }}
              class={INPUT_CLASS}
              accessibilityLabel={L("mobileNav.pinCodePlaceholder")}
              placeholder={L("mobileNav.pinCodePlaceholder")}
              keyboardType="number-pad"
              value={pinInput()}
              onChange={(e) => {
                pinInput.set(e.value.replace(/\D/g, "").slice(0, 6));
                pinError.set(null);
              }}
              onSubmit={submitPin}
            />
            <If when={Boolean(pinError())}>
              <Text role="alert" class="px-1 text-xs leading-5 text-destructive">{pinError()!}</Text>
            </If>
            <View
              role="button"
              accessibilityState={{ disabled: pinBusy() }}
              class={`${SECONDARY_CLASS} ${pinBusy() ? "opacity-60" : ""}`}
              onPress={submitPin}
            >
              <Text class="text-sm font-medium text-foreground">
                {pinBusy() ? L("mobileNav.pinConnectingBtn") : L("mobileNav.pinConnectBtn")}
              </Text>
            </View>
          </View>
        </If>
      </If>
    </View>
  );
}
