import * as fs from "fs/promises";
import { mount, signal, Text, View } from "nsh";
import os from "os";
import process from "process";
import { ChangedFiles } from "./components/task/ChangedFiles";
import { saveWriteBackup } from "./harness/hitl";
import { removeTestDir, setDataDir } from "./test-fs";
import type { ChatMessage } from "./types";

const dir = `${process.dataDir || os.homedir()}/.stoa-undo-card-${Math.random().toString(36).slice(2)}`;
const names = ["a.txt", "b.txt"];
const reply: ChatMessage = {
  id: "m",
  role: "assistant",
  content: "",
  toolCalls: names.map((name) => ({
    id: name[0],
    name: "write_text_file",
    args: JSON.stringify({ path: `${dir}/${name}`, content: "new" }),
    result: "OK",
  })),
};

/** The result of a reply whose files can be put back. */
function App() {
  const shown = signal(reply);
  const state = signal("");
  void (async () => {
    await fs.mkdir(dir, { recursive: true });
    setDataDir(`${dir}/data`);
    for (const name of names) {
      const fullPath = `${dir}/${name}`;
      await fs.writeFile(fullPath, "new");
      await saveWriteBackup("s", name[0], { fullPath, existed: true, previousContent: "old", isRewrite: true });
    }
    state.set("ready");
  })();
  const readBack = async () => {
    const texts = await Promise.all(names.map((name) => fs.readFile(`${dir}/${name}`, "utf8")));
    state.set(texts.join(" "));
    await removeTestDir(dir);
  };
  return (
    <View class="flex-1">
      <ChangedFiles locale={() => "en"} reply={shown} onOpenFile={() => {}} onNotice={() => {}} />
      <Text onPress={() => shown.set({ ...reply, filesElsewhere: "discarded" })}>discarded</Text>
      <Text onPress={() => shown.set(reply)}>kept</Text>
      <Text onPress={() => void readBack()}>read</Text>
      <Text>{state()}</Text>
    </View>
  );
}
mount(() => <App />);
