import { mount, signal } from "nsh";
import { getStrings } from "./i18n";
import { QuickAskPanel } from "./QuickAsk";

const open = signal(true);

mount(() => (
  <QuickAskPanel
    t={() => getStrings("en")}
    locale={() => "en"}
    open={open}
    onClose={() => open.set(false)}
    route={() => "cloud"}
    baseUrl={() => ""}
    cloud={() => ({ baseUrl: "https://fake.test/v1", model: "m", apiKey: "k" })}
    modelName={() => "M"}
  />
));
