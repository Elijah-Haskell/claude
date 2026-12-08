// "Drafting" tab on a client file. (Placeholder: filled in by the drafting work.)
import { h } from "../../../dom.js";
import { emptyState } from "../../../ui/components.js";
import { registerTab } from "../registry.js";

registerTab({
  id: "drafting",
  label: "Drafting",
  icon: "file-text",
  order: 60,
  render: async () => h("div", emptyState({ icon: "file-text", title: "Drafting", body: "Coming soon." })),
});
