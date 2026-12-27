import { mount } from "nsh";
import { ApprovalModal } from "./components/ApprovalModal";
import { getStrings } from "./i18n";

mount(() => (
  <ApprovalModal
    locale={() => "en"}
    t={() => getStrings("en")}
    pending={() => ({
      id: "a",
      req: {
        toolName: "run_shell",
        summary: "Run shell command",
        detail: "$ rm -rf build",
        riskLevel: "high",
        riskReason: "Destructive or privileged shell command",
      },
      resolve: () => undefined,
    })}
  />
));
