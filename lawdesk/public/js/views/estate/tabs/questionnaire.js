// "Questionnaire" tab on a client file. (Placeholder: filled in by the questionnaire work.)
import { h } from "../../../dom.js";
import { emptyState } from "../../../ui/components.js";
import { registerTab } from "../registry.js";

registerTab({
  id: "questionnaire",
  label: "Questionnaire",
  icon: "list-checks",
  order: 40,
  render: async () => h("div", emptyState({ icon: "list-checks", title: "Questionnaire", body: "Coming soon." })),
});
