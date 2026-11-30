// The owner's page: the bridge first, so the tab's page finds it as it starts, then the tab's page itself.
import { startBridge } from "./bridge.ts";
import "../ui/ui.ts";

void startBridge();
