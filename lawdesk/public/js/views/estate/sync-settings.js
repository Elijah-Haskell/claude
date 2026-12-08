// Settings > Clio and WealthCounsel sync. (Placeholder: filled in by the sync work.)
import { h } from "../../dom.js";
import { pageHeader, emptyState } from "../../ui/components.js";

export async function estateSyncSettingsView() {
  return h("div.page", pageHeader({ title: "Clio and WealthCounsel sync" }), emptyState({ icon: "refresh-cw", title: "Coming soon" }));
}
