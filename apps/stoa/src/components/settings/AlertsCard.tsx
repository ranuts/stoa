import { effect, lifecycle, Text, View } from "nsh";
import { tr, type I18nKey } from "../../i18n";
import {
  osNotificationPermission,
  refreshNotificationPermission,
  requestOsNotificationPermission,
} from "../../notifications";
import { FormRow, SectionLabel, SegmentedRow, SwitchRow, type SettingsModalProps } from "./shared";

/** When Stoa may show a system alert; the notification list gets every entry anyway. */
export function AlertsCard(props: SettingsModalProps) {
  const L = (k: I18nKey) => tr(props.locale(), k);
  // The user may come back from the system settings, where the answer was changed
  effect(() => {
    if (lifecycle() === "active") void refreshNotificationPermission();
  });

  return (
    <View class="flex-col gap-1.5">
      <SectionLabel id="notify.title" title={L("notify.title")} />
      <View class="rounded-2xl bg-secondary">
        <If when={osNotificationPermission() === "default"}>
          <FormRow
            label={L("notify.permission")}
            value={L("notify.allow")}
            active
            onPress={() => void requestOsNotificationPermission()}
          />
        </If>
        <If when={osNotificationPermission() === "denied"}>
          <View class="px-4 py-3 border-b border-border/60">
            <Text class="text-xs leading-5 text-muted-foreground">
              {L("notify.permissionDenied")}
            </Text>
          </View>
        </If>
        <SegmentedRow
          label={L("notify.doneLabel")}
          desc={L("notify.doneDesc")}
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
          last
          onToggle={props.onToggleNotifyQuestion}
        />
      </View>
    </View>
  );
}
