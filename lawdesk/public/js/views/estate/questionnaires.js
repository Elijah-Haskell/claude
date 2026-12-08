// The firm's questionnaires: list and builder. (Placeholder: filled in by the questionnaire work.)
import { h } from "../../dom.js";
import { pageHeader, emptyState } from "../../ui/components.js";

export async function questionnairesView() {
  return h("div.page", pageHeader({ title: "Questionnaires", breadcrumbs: [{ label: "Estate planning", href: "#/estate" }, { label: "Questionnaires" }] }), emptyState({ icon: "list-checks", title: "Coming soon" }));
}
export async function questionnaireEditView() {
  return questionnairesView();
}
