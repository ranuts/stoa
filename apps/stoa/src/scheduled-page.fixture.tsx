import { mount, Text, View } from "nsh";
import { ScheduledPage } from "./components/ScheduledPage";
import { addTask, editTask } from "./controllers/scheduler";
import type { Locale } from "./i18n";
import type { TaskRecord } from "./schedule";
import { createAppStore } from "./store/useAppStore";

const asText = ({ title, dailyAtMin, intervalMins, weekday, workspaceDir }: TaskRecord) =>
  [title, `every ${intervalMins}`, `at ${dailyAtMin}`, `on ${weekday}`, `in ${workspaceDir}`].join(" | ");

/** The scheduled page over a real task list, with what is saved spelled out below it. */
function App() {
  const store = createAppStore(false);
  store.locale.set("en");
  const use = (locale: Locale) => () => store.locale.set(locale);
  // As the page of an older version added it, without a time or a folder
  const addOld = () =>
    store.scheduledTasks.update((list) => [
      {
        id: "old",
        title: "Old draft",
        prompt: "Review recent commits and docs in the workspace and draft a concise progress summary.",
        intervalMins: 1440,
        enabled: true,
        lastRunAt: new Date(2026, 11, 29, 18, 30).getTime(),
      },
      ...list,
    ]);
  const addWeekly = () =>
    addTask(store, { title: "Weekly", prompt: "Sum up", intervalMins: 10080, weekday: 5, dailyAtMin: 900 });
  return (
    <View class="flex-1 bg-background">
      <ScheduledPage
        locale={store.locale}
        tasks={store.scheduledTasks}
        folder={store.workspaceDir}
        onPickFolder={async () => "/Users/me/project"}
        onAddTask={(draft) => void addTask(store, draft)}
        onEditTask={(id, draft) => void editTask(store, id, draft)}
        onToggleTask={() => {}}
        onRunTaskNow={() => {}}
        onDeleteTask={() => {}}
      />
      <View class="flex-row gap-3 px-4">
        <Text onPress={addOld}>add old</Text>
        <Text onPress={addWeekly}>add weekly</Text>
        <Text onPress={use("zh")}>use zh</Text>
      </View>
      <Each of={store.scheduledTasks()} key={(task) => task.id}>
        {(task) => <Text>{`saved ${asText(task())}`}</Text>}
      </Each>
    </View>
  );
}

mount(() => <App />);
