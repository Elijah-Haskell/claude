// "Clio & WealthCounsel" tab on a client file. (Placeholder: filled in by the sync work.)
import { h } from "../../../dom.js";
import { emptyState } from "../../../ui/components.js";
import { registerTab } from "../registry.js";

registerTab({
  id: "sync",
  label: "Clio & WealthCounsel",
  icon: "refresh-cw",
  order: 90,
  render: async () => h("div", emptyState({ icon: "refresh-cw", title: "Clio & WealthCounsel", body: "Coming soon." })),
});
