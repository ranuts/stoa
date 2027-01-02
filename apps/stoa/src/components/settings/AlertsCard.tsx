import { batch, effect, lifecycle, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { AppSettings } from "nsh/mobile";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { savePushAddressSecure } from "../../keychain";
import {
  osNotificationPermission,
  refreshNotificationPermission,
  requestOsNotificationPermission,
} from "../../notifications";
import { pushAddress, pushHost, readPushAddress, testPush } from "../../push";
import { FormRow, SectionLabel, SegmentedRow, SettingsGroup, SwitchRow, type SettingsModalProps } from "./shared";

/** When Stoa may show a system alert; the notification list gets every entry anyway. */
export function AlertsCard(props: SettingsModalProps) {
  const L = (k: I18nKey) => tr(props.locale(), k);
  const canOpenSettings = signal(false);
  effect(() => {
    if (props.desktop) return;
    void AppSettings.available()
      .then((ok) => canOpenSettings.set(ok))
      .catch(() => canOpenSettings.set(false));
  });
  // The user may come back from the system settings, where the answer was changed
  effect(() => {
    if (lifecycle() === "active") void refreshNotificationPermission();
  });

  return (
    <View class="flex-col gap-1.5">
      <SectionLabel id="notify.title" title={L("notify.title")} />
      <SettingsGroup>
        <If when={osNotificationPermission() === "default"}>
          <FormRow
            label={L("notify.permission")}
            value={L("notify.allow")}
            active
            onPress={() => void requestOsNotificationPermission()}
          />
        </If>
        <If when={osNotificationPermission() === "denied"}>
          <View class={`${props.desktop ? "px-0" : "px-4"} py-3 border-b border-border/60`}>
            <Text class="text-xs leading-5 text-muted-foreground">
              {L("notify.permissionDenied")}
            </Text>
          </View>
          <If when={canOpenSettings()}>
            <FormRow
              label={L("notify.openSystemSettings")}
              value="→"
              active
              onPress={() => void AppSettings.open().catch(() => undefined)}
            />
          </If>
        </If>
        <SegmentedRow
          label={L("notify.doneLabel")}
          desc={L(props.desktop ? "notify.doneDesc" : "notify.doneDescPhone")}
          value={props.notifyDone}
          options={[
            { id: "never", label: L("notify.never") },
            { id: "background", label: L("notify.background") },
            { id: "always", label: L("notify.always") },
          ]}
          onChange={props.onSetNotifyDone}
        />
        <SwitchRow
          label={L("notify.approvalLabel")}
          checked={props.notifyApproval()}
          onToggle={props.onToggleNotifyApproval}
        />
        <SwitchRow
          label={L("notify.questionLabel")}
          checked={props.notifyQuestion()}
          last={!props.desktop}
          onToggle={props.onToggleNotifyQuestion}
        />
        <If when={props.desktop}>
          <PushRow locale={props.locale} />
        </If>
      </SettingsGroup>
    </View>
  );
}

/** Where alerts go that are to reach a locked phone. */
function PushRow(props: { locale: () => Locale }) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const draft = signal("");
  /** What became of the last press. */
  const outcome = signal("");
  const save = () => {
    const address = readPushAddress(draft());
    if (!address) {
      outcome.set(L("push.invalid"));
      return;
    }
    batch(() => {
      pushAddress.set(address);
      draft.set("");
      outcome.set("");
    });
    void savePushAddressSecure(address).then((ok) => {
      if (!ok) outcome.set(L("push.notSaved"));
    });
  };
  const remove = () => {
    batch(() => {
      pushAddress.set("");
      outcome.set("");
    });
    void savePushAddressSecure("").then((ok) => {
      if (!ok) outcome.set(L("push.notRemoved"));
    });
  };
  const sendTest = async () => {
    const error = await testPush(pushAddress(), props.locale());
    outcome.set(error ? L("push.sendFailed", { error }) : L("push.sent"));
  };
  const button = (label: string, onPress: () => void) => (
    <View
      role="button"
      class="h-8 px-3 rounded-lg bg-background border border-border/80 hover:bg-muted items-center justify-center active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring"
      onPress={onPress}
    >
      <Text class="text-xs font-medium text-foreground">{label}</Text>
    </View>
  );
  return (
    <View class="px-4 py-3 flex-col gap-2">
      <View class="flex-col gap-0.5">
        <Text class="text-sm font-medium text-foreground">{L("push.label")}</Text>
        <Text class="text-xs leading-5 text-muted-foreground">{L("push.desc")}</Text>
      </View>
      <If
        when={pushAddress()}
        else={
          <View class="flex-row items-center gap-2">
            <Input
              accessibilityLabel={L("push.label")}
              class="flex-1 h-8 px-3 rounded-lg bg-background border border-border text-xs text-foreground placeholder:text-muted-foreground"
              placeholder={L("push.placeholder")}
              value={draft()}
              onChange={(e) => draft.set(e.value)}
              onSubmit={save}
            />
            {button(L("push.save"), save)}
          </View>
        }
      >
        <View class="flex-row items-center gap-2">
          <Text class="flex-1 min-w-0 text-xs text-foreground" style={{ numberOfLines: 1 }}>
            {/* The rest of the address is as good as a password */}
            {L("push.saved", { host: pushHost(pushAddress()) })}
          </Text>
          {button(L("push.tryIt"), () => void sendTest())}
          {button(L("push.remove"), remove)}
        </View>
      </If>
      <If when={Boolean(outcome())}>
        <Text class="text-xs leading-5 text-muted-foreground">{outcome()}</Text>
      </If>
    </View>
  );
}
