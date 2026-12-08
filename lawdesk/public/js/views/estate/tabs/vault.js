// "Vault" tab on a client file. (Placeholder: filled in by the vault work.)
import { h } from "../../../dom.js";
import { emptyState } from "../../../ui/components.js";
import { registerTab } from "../registry.js";

registerTab({
  id: "vault",
  label: "Vault",
  icon: "vault",
  order: 50,
  render: async () => h("div", emptyState({ icon: "vault", title: "Vault", body: "Coming soon." })),
});
