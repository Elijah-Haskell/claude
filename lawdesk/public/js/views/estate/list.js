// Estate planning: the list of client files (households) and the "New client file" dialog.

import { h, modal, toast } from "../../dom.js";
import { get, post } from "../../api.js";
import { pageHeader, button, pill, field, stat } from "../../ui/components.js";
import { dataTable } from "../../ui/table.js";
import { estateStyles, label, money, fmtDay } from "./shared.js";

const TONE = { invited: "neutral", in_progress: "info", submitted: "warning", in_review: "warning", drafting: "info", signed: "success", maintenance: "success", administration: "danger", closed: "neutral" };
export const statusPill = (s) => pill(label(s), TONE[s] || "neutral");

export async function estateListView() {
  estateStyles();
  const rows = await get("/estate/households");
  const count = (f) => rows.filter(f).length;
  const table = dataTable({
    rows,
    label: "Client files",
    noun: ["client file", "client files"],
    rowHref: (r) => `#/estate/${r.id}`,
    sort: { key: "updated", dir: "desc" },
    search: { placeholder: "Search client files", text: (r) => [r.name, r.ownerName, r.matterName] },
    columns: [
      { key: "name", label: "Client file", render: (r) => h("a", { href: `#/estate/${r.id}` }, r.name), sort: (r) => r.name },
      { key: "status", label: "Status", render: (r) => statusPill(r.status), sort: (r) => r.status },
      { key: "assets", label: "Assets listed", align: "right", render: (r) => money(r.assetTotalCents) || "—", sort: (r) => r.assetTotalCents },
      { key: "next", label: "Next deadline", render: (r) => (r.nextDueOn ? fmtDay(r.nextDueOn) : h("span.muted", "—")), sort: (r) => r.nextDueOn || "9999" },
      { key: "owner", label: "Attorney", render: (r) => r.ownerName || "", sort: (r) => r.ownerName || "" },
      { key: "updated", label: "Updated", render: (r) => fmtDay(r.updatedAt.slice(0, 10)), sort: (r) => r.updatedAt },
    ],
  });
  return h(
    "div.page.estate-page",
    pageHeader({
      title: "Estate planning",
      subtitle: "Client intake, the vault, Kansas drafting, and administration after a death or incapacity.",
      actions: [button("Questionnaires", { href: "#/estate/questionnaires", icon: "list-checks" }), button("New client file", { variant: "primary", icon: "plus", onclick: newHouseholdDialog })],
    }),
    h(
      "div.stats-row",
      stat({ label: "Waiting on clients", value: count((r) => r.status === "invited" || r.status === "in_progress"), icon: "inbox" }),
      stat({ label: "Ready for review", value: count((r) => r.status === "submitted" || r.status === "in_review"), icon: "file-text", tone: "warning" }),
      stat({ label: "In administration", value: count((r) => r.openAdmins > 0), icon: "landmark", tone: "danger" }),
      stat({ label: "Plans kept current", value: count((r) => r.status === "signed" || r.status === "maintenance"), icon: "circle-check", tone: "success" }),
    ),
    table,
  );
}

export function newHouseholdDialog() {
  const f = (n, attrs = {}) => h("input", { name: n, ...attrs });
  const err = h("p.error-text", { role: "alert" });
  const form = h(
    "form.modal-body.estate-form",
    h("p.muted", "One client, or a couple planning together. You can add children, other family and everyone else later, or let the clients do it in the questionnaire."),
    h(
      "div.estate-grid",
      field("Client first name", f("c1first", { required: true }), { required: true }),
      field("Client last name", f("c1last", { required: true }), { required: true }),
      field("Client email", f("c1email", { type: "email" }), { hint: "Where the questionnaire link goes" }),
      field("Client date of birth", f("c1dob", { type: "date" })),
      field("Spouse first name", f("c2first"), { optional: true }),
      field("Spouse last name", f("c2last"), { optional: true }),
      field("Spouse email", f("c2email", { type: "email" }), { optional: true }),
      field("County of residence", f("county", { placeholder: "e.g. Sedgwick" })),
    ),
    err,
    h("div.form-actions", button("Cancel", { onclick: () => dlg.close() }), button("Create client file", { variant: "primary", type: "submit" })),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(form));
    const clients = [{ firstName: v.c1first, lastName: v.c1last, email: v.c1email || null, dob: v.c1dob || null }];
    if (v.c2first) clients.push({ firstName: v.c2first, lastName: v.c2last || v.c1last, email: v.c2email || null });
    const name = clients.length === 2 ? (clients[0].lastName === clients[1].lastName ? `${clients[0].firstName} and ${clients[1].firstName} ${clients[0].lastName}` : `${clients[0].firstName} ${clients[0].lastName} and ${clients[1].firstName} ${clients[1].lastName}`) : `${clients[0].firstName} ${clients[0].lastName}`;
    try {
      const hh = await post("/estate/households", { name, clients, county: v.county || null });
      dlg.close();
      toast("Client file created");
      location.hash = `#/estate/${hh.id}`;
    } catch (x) {
      err.textContent = x.message;
    }
  });
  const dlg = modal("New client file", form, { wide: true });
}
