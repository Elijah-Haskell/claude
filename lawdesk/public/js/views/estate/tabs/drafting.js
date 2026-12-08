// "Drafting" tab on a client file: Kansas documents generated from the file's data, for the
// attorney to review and approve. Drafts never reach the client portal; an attorney approves each
// one before it can be saved to the matter or marked for signing.

import { h, replace, toast, modal } from "../../../dom.js";
import { get, post, patch, del } from "../../../api.js";
import { state } from "../../../state.js";
import { button, card, pill, callout, emptyState, field, useStyles, loadingBlock, segmented } from "../../../ui/components.js";
import { dataTable } from "../../../ui/table.js";
import { registerTab } from "../registry.js";
import { fullName, fmtDay } from "../shared.js";

const STATUS = {
  draft: ["Draft", "neutral"],
  attorney_approved: ["Attorney approved", "info"],
  sent_for_signing: ["Out for signing", "warning"],
  signed: ["Signed", "success"],
  superseded: ["Superseded", "neutral"],
};
const statusPill = (s) => pill(STATUS[s]?.[0] ?? s, STATUS[s]?.[1] ?? "neutral");
const LEVEL = { error: ["Must fix", "danger"], warning: ["Decide", "warning"], info: ["Note", "info"] };
const isAttorney = () => ["attorney", "admin"].includes(state.account?.role);
const when = (iso) => (iso ? fmtDay(iso.slice(0, 10)) : "");

/** The server escapes every piece of text; this keeps only the tags and classes the renderer emits. */
const OK_TAGS = new Set(["ARTICLE", "DIV", "P", "H1", "H2", "STRONG", "BR", "HR", "SPAN"]);
function safeFragment(html) {
  const t = document.createElement("template");
  t.innerHTML = html;
  const walk = (node) => {
    for (const el of [...node.children]) {
      if (!OK_TAGS.has(el.tagName)) {
        el.replaceWith(document.createTextNode(el.textContent));
        continue;
      }
      for (const a of [...el.attributes]) {
        const keep = a.name === "class" || a.name.startsWith("data-") || a.name === "aria-hidden";
        if (!keep) el.removeAttribute(a.name);
      }
      walk(el);
    }
  };
  walk(t.content);
  return t.content;
}

function warningList(ws, { compact = false } = {}) {
  if (!ws.length) return h("p.muted", "No warnings.");
  const order = { error: 0, warning: 1, info: 2 };
  return h(
    "ul.ksd-warnings" + (compact ? ".compact" : ""),
    [...ws].sort((a, b) => order[a.level] - order[b.level]).map((w) =>
      h(
        "li.ksd-w.ksd-w-" + w.level,
        pill(LEVEL[w.level][0], LEVEL[w.level][1]),
        h("span.ksd-w-text", w.message, w.cite ? h("a.ksd-cite", { href: w.url, target: "_blank", rel: "noopener noreferrer" }, ` ${w.cite}`) : null),
      ),
    ),
  );
}

registerTab({
  id: "drafting",
  label: "Drafting",
  icon: "file-text",
  order: 60,
  render: async (ctx) => {
    useStyles("estate-drafting");
    const root = h("div.estate-stack.ksd");
    let openId = null;
    const draw = async () => {
      replace(root, loadingBlock());
      const data = await get(`/estate/households/${ctx.hid}/drafting`);
      replace(root, openId ? await viewer(ctx, data, openId, { back: () => ((openId = null), draw()), reopen: (id) => ((openId = id), draw()) }) : await overview(ctx, data, (id) => ((openId = id), draw())));
    };
    await draw();
    return root;
  },
});

// ---------------------------------------------------------------- overview: generate + list

async function overview(ctx, data, open) {
  const b = ctx.bundle;
  const clients = b.people.filter((p) => p.role === "client" || p.role === "spouse").sort((x, y) => x.position - y.position);
  const living = clients.filter((c) => !c.deceasedOn);
  const byType = Object.fromEntries(data.types.map((t) => [t.type, t]));
  const people = Object.fromEntries(b.people.map((p) => [p.id, fullName(p)]));
  const form = { personId: (living[0] ?? clients[0])?.id, types: new Set(), assetIds: new Set(), options: { poaEffective: "immediate", trustAge: 25, requestNoBond: true, requestSimplified: true } };

  const checkSlot = h("div.ksd-check");
  const assetSlot = h("div.ksd-assets");
  const typeBoxes = h("div.ksd-types");
  const GROUPS = [
    ["Core plan", ["will", "pour_over_will", "revocable_trust", "financial_poa", "healthcare_poa", "living_will"]],
    ["Property and accounts", ["tod_deed", "digital_assets_authorization", "funding_letter"]],
    ["After a death, and signing", ["small_estate_affidavit", "execution_instructions"]],
  ];
  const typeHint = (t) => {
    const e = t.execution;
    if (!e) return "";
    if (e.wetInk && e.witnesses) return "Wet ink, 2 witnesses";
    if (e.notary === "required") return "Notary required";
    if (e.notary === "or_witnesses") return "2 witnesses or notary";
    if (e.notary === "recommended") return "Notary recommended";
    return "No signature formalities";
  };
  replace(
    typeBoxes,
    GROUPS.map(([g, types]) =>
      h(
        "fieldset.ksd-typegroup",
        h("legend", g),
        types
          .filter((t) => byType[t])
          .map((t) =>
            h(
              "label.ksd-type",
              h("input", { type: "checkbox", value: t, onchange: (e) => (e.target.checked ? form.types.add(t) : form.types.delete(t), drawAssets()) }),
              h("span.ksd-type-text", h("span.ksd-type-label", byType[t].label), h("span.ksd-type-hint", typeHint(byType[t]))),
            ),
          ),
      ),
    ),
  );

  let check = null;
  async function refreshCheck() {
    replace(checkSlot, h("p.muted", "Checking the client file…"));
    check = await get(`/estate/households/${ctx.hid}/drafting/check?personId=${form.personId}`);
    form.assetIds = new Set(check.realEstate.map((a) => a.id));
    const counts = { error: 0, warning: 0, info: 0 };
    check.warnings.forEach((w) => counts[w.level]++);
    replace(
      checkSlot,
      h(
        "details.ksd-precheck",
        { open: counts.error > 0 },
        h("summary", h("strong", "Before drafting: "), `${counts.error} to fix, ${counts.warning} to decide, ${counts.info} notes`),
        warningList(check.warnings, { compact: true }),
      ),
    );
    drawAssets();
  }
  function drawAssets() {
    if (!check || !form.types.has("tod_deed")) return replace(assetSlot);
    replace(
      assetSlot,
      field(
        "Transfer-on-death deeds for",
        h(
          "div.ksd-asset-list",
          check.realEstate.length
            ? check.realEstate.map((a) =>
                h(
                  "label.estate-check",
                  h("input", { type: "checkbox", checked: form.assetIds.has(a.id), onchange: (e) => (e.target.checked ? form.assetIds.add(a.id) : form.assetIds.delete(a.id)) }),
                  h("span", a.description, a.county ? h("span.muted", ` · ${a.county} County`) : null, a.hasLegalDescription ? null : pill("No legal description", "danger")),
                ),
              )
            : h("span.muted", "No Kansas real estate is recorded for this client."),
          check.outOfState.length ? h("p.field-hint", `Outside Kansas (needs that state's law): ${check.outOfState.map((a) => `${a.description} (${a.state})`).join(", ")}`) : null,
        ),
      ),
    );
  }

  const clientSel = segmented(
    clients.map((c) => ({ value: c.id, label: fullName(c) + (c.deceasedOn ? " (deceased)" : "") })),
    form.personId,
    (v) => ((form.personId = Number(v)), refreshCheck()),
    { label: "Client" },
  );
  const generateBtn = button("Generate drafts", {
    variant: "primary",
    icon: "file-plus",
    onclick: async () => {
      if (!form.types.size) return toast("Choose at least one document");
      generateBtn.disabled = true;
      try {
        const made = await post(`/estate/households/${ctx.hid}/drafts`, { personId: form.personId, types: [...form.types], assetIds: [...form.assetIds], options: form.options });
        toast(`${made.length} draft${made.length === 1 ? "" : "s"} generated`);
        open(made[0].id);
      } catch (x) {
        toast(x.message, { error: true });
        generateBtn.disabled = false;
      }
    },
  });

  const options = h(
    "div.ksd-options",
    field("Financial POA takes effect", segmented([{ value: "immediate", label: "Now" }, { value: "springing", label: "On disability" }], "immediate", (v) => (form.options.poaEffective = v), { label: "Financial POA takes effect" })),
    field("Trust shares for young beneficiaries end at age", h("input", { type: "number", min: 18, max: 40, value: 25, onchange: (e) => (form.options.trustAge = Number(e.target.value)) }), { hint: "Unless a gift's conditions give another age" }),
    h("label.estate-check", h("input", { type: "checkbox", checked: true, onchange: (e) => (form.options.requestNoBond = e.target.checked) }), h("span", "Will asks that no bond be required")),
    h("label.estate-check", h("input", { type: "checkbox", checked: true, onchange: (e) => (form.options.requestSimplified = e.target.checked) }), h("span", "Will asks for simplified administration (K.S.A. 59-3201 et seq.)")),
  );

  const live = data.drafts.filter((d) => d.status !== "superseded");
  const old = data.drafts.filter((d) => d.status === "superseded");
  const table = (rows) =>
    dataTable({
      rows,
      label: "Drafts",
      noun: ["draft", "drafts"],
      columns: [
        { key: "title", label: "Document", render: (d) => h("a", { href: "#", onclick: (e) => (e.preventDefault(), open(d.id)) }, d.title), sort: (d) => d.title },
        { key: "for", label: "Client", render: (d) => people[d.forPersonId] ?? "" },
        { key: "status", label: "Status", render: (d) => h("span.ksd-flags", statusPill(d.status), d.stale ? pill("Out of date", "warning") : null), sort: (d) => d.status },
        {
          key: "issues",
          label: "Review",
          render: (d) =>
            h(
              "span.ksd-flags",
              d.warningCounts.error ? pill(`${d.warningCounts.error} to fix`, "danger") : null,
              d.placeholders ? pill(`${d.placeholders} statutory text`, "warning", { title: "Passages to fill with official text" }) : null,
              !d.warningCounts.error && !d.placeholders ? h("span.muted", "—") : null,
            ),
        },
        { key: "updated", label: "Updated", render: (d) => when(d.updatedAt), sort: (d) => d.updatedAt },
      ],
    });

  const page = h(
    "div.estate-stack",
    callout({
      tone: "info",
      title: "Drafts for attorney review",
      body: "Documents are assembled from this client file using Kansas statutory requirements. Every draft carries a DRAFT header until an attorney approves it, and nothing is shared with the client before then. Statutory forms the tool could not copy word for word are left as highlighted placeholders. Not legal advice.",
    }),
    card({
      title: "Draft Kansas documents",
      icon: "file-plus",
      body: h(
        "div.ksd-generate",
        field("Client", clientSel),
        checkSlot,
        h("div.ksd-section-label", "Documents"),
        typeBoxes,
        assetSlot,
        h("details.ksd-more", h("summary", "Drafting choices"), options),
        h("div.form-actions", generateBtn),
      ),
    }),
    card({
      title: "Drafts",
      subtitle: "Newest first. Open a draft to review, approve and track signing.",
      icon: "folder-open",
      flush: true,
      body: live.length ? table(live) : emptyState({ icon: "file-text", title: "No drafts yet", body: "Choose documents above and generate them.", compact: true }),
    }),
    old.length ? h("details.ksd-old", h("summary", `Superseded drafts (${old.length})`), table(old)) : null,
  );
  refreshCheck().catch((x) => replace(checkSlot, callout({ tone: "danger", title: "Couldn't check the client file", body: x.message })));
  return page;
}

// ---------------------------------------------------------------- one draft

async function viewer(ctx, data, id, nav) {
  const base = `/estate/households/${ctx.hid}/drafts/${id}`;
  let d;
  try {
    d = await get(base);
  } catch (x) {
    return callout({ tone: "danger", title: "Couldn't open the draft", body: x.message, action: button("Back to drafts", { onclick: nav.back }) });
  }
  const req = d.requirements;
  const act = (label, fn, opts = {}) =>
    button(label, {
      ...opts,
      onclick: async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          await fn();
        } catch (x) {
          toast(x.message, { error: true });
          btn.disabled = false;
        }
      },
    });
  const reload = () => nav.reopen(id);
  const download = (ext, label) => button(label, { href: `/api${base}/${ext}`, icon: "download", size: "sm", download: "" });

  const actions = [];
  if (d.status !== "superseded") actions.push(act(d.status === "draft" ? "Regenerate" : "New draft from current data", async () => {
    const n = await post(`${base}/regenerate`);
    toast(n.id === d.id ? "Draft regenerated" : "New draft created");
    nav.reopen(n.id);
  }, { icon: "refresh-cw", size: "sm", variant: d.stale ? "primary" : "secondary" }));
  if (d.status === "draft" && isAttorney()) actions.push(act("Approve", async () => approveDialog(base, d, reload), { icon: "clipboard-check", size: "sm", variant: d.stale ? "secondary" : "primary", disabled: d.stale }));
  if (d.status === "draft" && !isAttorney()) actions.push(h("span.ksd-hint", "An attorney must approve this draft."));
  if (["attorney_approved", "sent_for_signing", "signed"].includes(d.status))
    actions.push(act(d.documentId ? "Save new version to matter" : "Save to matter documents", async () => {
      const r = await post(`${base}/save`, {});
      toast(r.createdMatter ? "Saved. A matter was opened for this client file." : "Saved to the matter's documents");
      reload();
    }, { icon: "folder-input", size: "sm" }));
  if (d.status === "attorney_approved") actions.push(act("Mark out for signing", async () => (await post(`${base}/status`, { status: "sent_for_signing" }), reload()), { icon: "pencil", size: "sm" }));
  if (d.status === "sent_for_signing") actions.push(act("Mark signed", async () => (await post(`${base}/status`, { status: "signed" }), toast("Marked signed"), reload()), { icon: "circle-check", size: "sm", variant: "primary" }));
  if (["attorney_approved", "sent_for_signing"].includes(d.status) && isAttorney()) actions.push(act("Return to draft", async () => (await post(`${base}/status`, { status: "draft" }), reload()), { size: "sm", variant: "ghost" }));
  if (d.status === "draft") actions.push(act("Delete", async () => {
    if (!confirm("Delete this draft?")) return;
    await del(base);
    toast("Draft deleted");
    nav.back();
  }, { icon: "trash-2", size: "sm", variant: "ghost" }));

  const paper = h("div.ksd-paper" + (d.status === "draft" ? ".is-draft" : ""));
  paper.append(safeFragment(d.body));

  const header = h(
    "div.ksd-viewhead",
    button("All drafts", { icon: "chevron-left", size: "sm", variant: "ghost", onclick: nav.back }),
    h("div.ksd-viewtitle", h("h2", d.title), h("div.ksd-flags", statusPill(d.status), d.stale ? pill("Out of date", "warning") : null, h("span.muted", `Template ${d.templateVersion}`), d.approvedAt ? h("span.muted", `Approved by ${d.approvedByName ?? "attorney"} on ${when(d.approvedAt)}`) : null)),
    h("div.ksd-actions", actions),
  );

  const side = h(
    "div.ksd-side",
    d.stale ? callout({ tone: "warning", title: "Client data changed", body: "The client file changed after this draft was generated. Regenerate it before approving or signing." }) : null,
    card({ title: "Review", icon: "list-checks", body: warningList(d.warnings) }),
    executionCard(base, d, req, reload),
    card({
      title: "Files",
      icon: "download",
      body: h(
        "div.ksd-files",
        download("docx", d.status === "draft" ? "Word (draft)" : "Word"),
        download("html", d.status === "draft" ? "HTML (draft)" : "HTML"),
        d.documentId ? h("a.btn.small.ghost", { href: `#/documents` }, "Saved in documents") : null,
      ),
    }),
    card({
      title: "Sources",
      icon: "scale",
      body: h(
        "ul.ksd-sources",
        d.sources.map((s) => h("li", h("a", { href: s.url, target: "_blank", rel: "noopener noreferrer" }, s.cite), " ", pill({ verbatim: "Wording copied", structure: "Layout only", placeholder: "Insert text", rule: "Rule followed" }[s.use] ?? s.use, s.use === "placeholder" ? "warning" : s.use === "verbatim" ? "success" : "neutral"), s.note ? h("div.ksd-source-note", s.note) : null)),
      ),
    }),
    card({ title: "History", icon: "history", body: h("ul.ksd-history", d.events.map((e) => h("li", h("strong", e.action.replace(/^status_/, "status: ").replace(/_/g, " ")), " ", h("span.muted", `${when(e.at)}${e.userName ? " · " + e.userName : ""}`), e.detail ? h("div.muted", e.detail) : null))) }),
  );
  return h("div.estate-stack", header, h("div.ksd-view", h("div.ksd-paper-wrap", paper), side));
}

function approveDialog(base, d, done) {
  const hasIssues = d.warningCounts.error + d.warningCounts.warning > 0;
  const ackW = h("input", { type: "checkbox" });
  const ackP = h("input", { type: "checkbox" });
  const err = h("p.error-text", { role: "alert" });
  const body = h(
    "div.modal-body.ksd-approve",
    h("p", "Approving removes the DRAFT header and attorney notes, and lets staff save the document and arrange signing. Approval is recorded with your name and the time."),
    hasIssues ? warningList(d.warnings.filter((w) => w.level !== "info"), { compact: true }) : null,
    hasIssues ? h("label.estate-check", ackW, h("span", "I have reviewed these warnings and dealt with each one.")) : null,
    d.placeholders ? h("label.estate-check", ackP, h("span", `I will replace the ${d.placeholders} highlighted placeholder${d.placeholders === 1 ? "" : "s"} with the official statutory or Judicial Council text before this is signed.`)) : null,
    err,
    h(
      "div.form-actions",
      h("span.spacer"),
      button("Cancel", { onclick: () => dlg.close() }),
      button("Approve", {
        variant: "primary",
        onclick: async () => {
          err.textContent = "";
          try {
            await post(`${base}/approve`, { acknowledgeWarnings: ackW.checked, acknowledgePlaceholders: ackP.checked });
            dlg.close();
            toast("Approved");
            done();
          } catch (x) {
            err.textContent = x.message;
          }
        },
      }),
    ),
  );
  const dlg = modal("Approve this draft", body, { subtitle: d.title });
}

function executionCard(base, d, req, reload) {
  const e = d.execution;
  const locked = d.status === "draft" || d.status === "superseded";
  const boxes = req.items.map((it) =>
    h(
      "label.estate-check.ksd-item",
      h("input", { type: "checkbox", checked: !!e.items[it.key]?.done, disabled: locked, onchange: async (ev) => {
        try {
          await patch(`${base}/execution`, { items: { [it.key]: ev.target.checked } });
        } catch (x) {
          ev.target.checked = !ev.target.checked;
          toast(x.message, { error: true });
        }
      } }),
      h("span", it.label, it.required ? null : h("span.muted", " (optional)")),
    ),
  );
  const wantsWitnesses = req.witnesses > 0;
  const w1 = h("input", { value: e.witnesses[0] ?? "", disabled: locked, placeholder: "Full name" });
  const w2 = h("input", { value: e.witnesses[1] ?? "", disabled: locked, placeholder: "Full name" });
  const notary = h("input", { value: e.notary ?? "", disabled: locked, placeholder: "Name on the commission" });
  const signedOn = h("input", { type: "date", value: e.signedOn ?? "", disabled: locked });
  const meetingOn = h("input", { type: "date", value: e.meetingOn ?? "", disabled: locked });
  const recordedOn = h("input", { type: "date", value: e.recordedOn ?? "", disabled: locked });
  const recording = h("input", { value: e.recording ?? "", disabled: locked, placeholder: "Book/page or document number" });
  let method = e.method || "";
  const problems = h("div");
  const save = button("Save signing details", {
    size: "sm",
    disabled: locked,
    onclick: async () => {
      try {
        const r = await patch(`${base}/execution`, { witnesses: [w1.value, w2.value], notary: notary.value, signedOn: signedOn.value || null, meetingOn: meetingOn.value || null, recordedOn: recordedOn.value || null, recording: recording.value, method });
        replace(problems, r.witnessProblems?.length ? callout({ tone: "danger", title: "Witness problem", body: r.witnessProblems.join(" ") }) : null);
        toast("Saved");
        if (!r.witnessProblems?.length) reload();
      } catch (x) {
        toast(x.message, { error: true });
      }
    },
  });
  return card({
    title: "Signing",
    icon: "pencil",
    body: h(
      "div.ksd-exec",
      h("p.ksd-exec-summary", req.summary),
      h(
        "dl.ksd-req",
        h("dt", "Witnesses"),
        h("dd", req.witnessRule),
        h("dt", "Notary"),
        h("dd", { required: "Required", or_witnesses: "Two qualified witnesses or a notary", recommended: "Recommended", no: "Not needed" }[req.notary]),
        h("dt", "Ink"),
        h("dd", req.wetInk ? "Wet ink on paper" : "Paper original"),
        h("dt", "E-signature"),
        h("dd", req.eSignBlocked),
        req.record ? h("dt", "Recording") : null,
        req.record ? h("dd", "Record with the register of deeds of the county where the land is, before the owner's death.") : null,
      ),
      locked ? h("p.ksd-hint", d.status === "draft" ? "The checklist opens once an attorney approves the draft." : "This draft was superseded.") : null,
      h("div.ksd-items", boxes),
      req.notary === "or_witnesses"
        ? field("Signed with", segmented([{ value: "witnesses", label: "Two witnesses" }, { value: "notary", label: "Notary" }], method, (v) => (method = v), { label: "Signed with" }))
        : null,
      h(
        "div.estate-grid",
        field("Signing meeting", meetingOn),
        field("Date signed", signedOn),
        wantsWitnesses ? field("Witness 1", w1) : null,
        wantsWitnesses ? field("Witness 2", w2) : null,
        req.notary !== "no" ? field("Notary", notary) : null,
        req.record ? field("Date recorded", recordedOn) : null,
        req.record ? field("Recording reference", recording) : null,
      ),
      problems,
      h("div.form-actions", save),
    ),
  });
}
