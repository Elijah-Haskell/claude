// "Administration" tab on a client file. (Placeholder: filled in by the administration work.)
import { h } from "../../../dom.js";
import { emptyState } from "../../../ui/components.js";
import { registerTab } from "../registry.js";

registerTab({
  id: "administration",
  label: "Administration",
  icon: "landmark",
  order: 70,
  render: async () => h("div", emptyState({ icon: "landmark", title: "Administration", body: "Coming soon." })),
});
