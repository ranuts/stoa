import { Text, View } from "nsh";
import type { PendingPairLink } from "../controllers/remote-bridge";
import { tr, type I18nKey, type Locale } from "../i18n";
import { Z_LAYER } from "./ui/layers";
import { OverlayModal } from "./ui/OverlayModal";

export interface PairLinkModalProps {
  locale: () => Locale;
  pending: () => PendingPairLink | null;
}

/** Asks before a link opened from outside the app connects this device to a computer. */
export function PairLinkModal(props: PairLinkModalProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const answer = (accepted: boolean) => props.pending()?.resolve(accepted);

  const consequence = () => {
    const link = props.pending();
    if (!link) return "";
    if (link.replaces) return L("pairing.confirmReplaces", { name: link.replaces });
    return link.sameName ? L("pairing.confirmSameName", { name: link.sameName }) : "";
  };

  return (
    <OverlayModal
      zIndex={Z_LAYER.PAIR_MODAL}
      containerClass="px-5"
      backdropAlpha={0.45}
      dismissLabel={L("common.cancel")}
      onDismiss={() => answer(false)}
    >
      <View
        focusable={false}
        accessible={false}
        class="w-full max-w-md rounded-2xl bg-card border border-border shadow-2xl p-5 flex-col gap-3"
        onPress={() => {}}
      >
        <Text class="text-base font-semibold text-foreground">{L("pairing.confirmTitle")}</Text>
        <View class="rounded-r-lg bg-secondary border-l-2 border-accent px-3.5 py-2.5 flex-col gap-1">
          <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
            {props.pending()?.name ?? ""}
          </Text>
          <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 2 }}>
            {props.pending()?.isRelay
              ? L("pairing.confirmViaRelay", { host: props.pending()?.host ?? "" })
              : L("pairing.confirmDirect", { host: props.pending()?.host ?? "" })}
          </Text>
        </View>
        <Text class="text-sm text-muted-foreground leading-5">{L("pairing.confirmBody")}</Text>
        <If when={consequence() !== ""}>
          <Text class="text-sm text-foreground leading-5">{consequence()}</Text>
        </If>
        <View class="flex-row gap-2 pt-1">
          <View
            role="button"
            class="flex-1 h-11 rounded-xl bg-secondary border border-border items-center justify-center active:bg-muted transition-colors"
            onPress={() => answer(false)}
          >
            <Text class="text-sm font-medium text-foreground">{L("common.cancel")}</Text>
          </View>
          <View
            role="button"
            class="flex-1 h-11 rounded-xl bg-primary items-center justify-center active:opacity-85 transition-opacity"
            onPress={() => answer(true)}
          >
            <Text class="text-sm font-semibold text-primary-foreground">
              {L("pairing.confirmConnect")}
            </Text>
          </View>
        </View>
      </View>
    </OverlayModal>
  );
}
