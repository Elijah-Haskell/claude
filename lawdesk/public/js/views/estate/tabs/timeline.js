// "Timeline" tab on a client file. (Placeholder: filled in by the timeline work.)
import { h } from "../../../dom.js";
import { emptyState } from "../../../ui/components.js";
import { registerTab } from "../registry.js";

registerTab({
  id: "timeline",
  label: "Timeline",
  icon: "calendar-clock",
  order: 80,
  render: async () => h("div", emptyState({ icon: "calendar-clock", title: "Timeline", body: "Coming soon." })),
});
