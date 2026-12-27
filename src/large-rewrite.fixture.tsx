import * as fs from "fs/promises";
import { mount, View } from "nsh";
import os from "os";
import process from "process";
import { ChangedFiles } from "./components/task/ChangedFiles";
import { WorkspaceChangesTab } from "./components/workspace/ChangesTab";
import { saveWriteBackup } from "./harness/hitl";
import { removeTestDir, setDataDir } from "./test-fs";
import type { ChatMessage, Session } from "./types";

const dir = `${process.dataDir || os.homedir()}/.stoa-large-rewrite-${Math.random().toString(36).slice(2)}`;
const path = `${dir}/big.txt`;
const reply: ChatMessage = {
  id: "m",
  role: "assistant",
  content: "",
  toolCalls: [
    { id: "w1", name: "write_text_file", args: JSON.stringify({ path, content: "new" }), result: "OK" },
  ],
  deliverables: [{ path, action: "created", toolCallId: "w1", timestamp: 1 }],
};
const session: Session = { id: "s", title: "s", messages: [reply] };

/** Both views of a file whose earlier text was too large to keep. */
function App() {
  return (
    <View class="flex-1">
      <ChangedFiles locale={() => "en"} reply={() => reply} onOpenFile={() => {}} onNotice={() => {}} />
      <WorkspaceChangesTab
        locale={() => "en"}
        rootDir={() => ""}
        deliverables={() => reply.deliverables ?? []}
        session={() => session}
        onPreviewFile={() => {}}
        onNotice={() => {}}
      />
    </View>
  );
}
async function saveBackup() {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path, "new");
  setDataDir(`${dir}/data`);
  await saveWriteBackup("s", "w1", { fullPath: path, existed: true, tooLarge: true, isRewrite: true });
  await removeTestDir(dir);
}
void saveBackup();
mount(() => <App />);
