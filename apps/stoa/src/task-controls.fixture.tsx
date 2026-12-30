import { mount, View } from "nsh";
import { TaskControls } from "./components/task/TaskControls";

mount(() => (
  <View class="p-4 flex-row">
    <TaskControls
      locale={() => "en"}
      autoRoute={() => false}
      modelLabel={() => ""}
      enableThinking={() => false}
      webSearchEnabled={() => false}
      permissionMode={() => "auto"}
      onToggleMenu={() => {}}
    />
  </View>
));
