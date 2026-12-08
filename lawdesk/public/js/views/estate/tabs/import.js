// "Import data" tab: bring accounts, online accounts and property details into a client file from
// spreadsheets, password-manager exports, documents, a bank link (Plaid) and county records.
// Every import opens a review: nothing is written to the file until someone accepts it.

import { h, toast, modal, select, replace } from "../../../dom.js";
import { get, post, put, del } from "../../../api.js";
import { card, pill, callout, button, emptyState, useStyles, field, segmented, withLoading } from "../../../ui/components.js";
import { dataTable } from "../../../ui/table.js";
import { sendFile } from "../../../upload.js";
import { state } from "../../../state.js";
import { registerTab } from "../registry.js";
import { recordDialog, label, options, money, fullName, personOptions, fmtDay } from "../shared.js";
import { ASSET_DEFS } from "./assets.js";

const SOURCE_LABELS = { csv: "Spreadsheet", password_manager: "Password manager", document_extraction: "Document", plaid: "Bank link", county_records: "County records" };
const STATUS = { review: ["Needs review", "warning"], accepted: ["Done", "success"], rejected: ["All rejected", "neutral"], failed: ["Nothing found", "danger"] };
const KIND = { asset: "Asset", debt: "Debt", digital: "Online account", person: "Person" };

const readText = (file) =>
  new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(new Error("Couldn't read the file"));
    r.readAsText(file);
  });

function confidencePill(c) {
  const pct = Math.round((c ?? 0) * 100);
  const [t, tone] = c >= 0.8 ? ["High", "success"] : c >= 0.6 ? ["Medium", "warning"] : ["Low", "danger"];
  return pill(`${t} ${pct}%`, tone, { title: "How sure the reader is. Check every value against the source either way." });
}

/** The fields worth showing for a proposal, as label/value pairs. */
function details(p, people) {
  const d = p.data;
  const who = (id) => fullName(people.find((x) => x.id === id));
  const rows = {
    asset: [
      ["Kind", label(d.category)],
      ["Value", d.valueCents != null ? `${money(d.valueCents)}${d.valueAsOf ? ` as of ${fmtDay(d.valueAsOf)}` : ""}` : null],
      ["Face amount", d.faceAmountCents != null ? money(d.faceAmountCents) : null],
      ["Titled", d.ownership ? label(d.ownership) : null],
      ["Owner", d.ownerPersonId ? who(d.ownerPersonId) : null],
      ["County", d.county],
      ["Parcel", d.parcelId],
      ["Legal description", d.legalDescription],
      ["Beneficiaries", d.titleNotes],
      ["Notes", d.notes],
    ],
    debt: [
      ["Kind", label(d.kind)],
      ["Balance", d.balanceCents != null ? `${money(d.balanceCents)}${d.balanceAsOf ? ` as of ${fmtDay(d.balanceAsOf)}` : ""}` : null],
      ["Notes", d.notes],
    ],
    digital: [
      ["Kind", label(d.category)],
      ["Web address", d.url],
      ["Owner", d.ownerPersonId ? who(d.ownerPersonId) : null],
      ["Password", p.hasSecret ? "Kept, encrypted (stored only if accepted)" : null],
      ["Notes", d.notes],
    ],
    person: [
      ["Relationship", d.relationship],
      ["Role", d.role ? label(d.role) : null],
      ["Notes", d.notes],
    ],
  }[p.kind];
  return h(
    "dl.acq-details",
    rows.filter(([, v]) => v != null && v !== "").map(([k, v]) => h("div", h("dt", k), h("dd", String(v)))),
  );
}

function defsFor(kind, o) {
  if (kind === "asset") return ASSET_DEFS(o);
  if (kind === "debt")
    return [
      { key: "kind", label: "Kind", type: "select", options: options(o.debtKinds), required: true },
      { key: "creditor", label: "Owed to", required: true },
      { key: "accountLast4", label: "Last 4 of account" },
      { key: "ownerPersonId", label: "Whose debt", type: "person" },
      { key: "balanceCents", label: "Balance", type: "money" },
      { key: "balanceAsOf", label: "Balance as of", type: "date" },
      { key: "notes", label: "Notes", type: "textarea" },
    ];
  if (kind === "digital")
    return [
      { key: "category", label: "Kind", type: "select", options: options(o.digitalCategories), required: true },
      { key: "service", label: "Service", required: true },
      { key: "url", label: "Web address" },
      { key: "username", label: "Username or email" },
      { key: "ownerPersonId", label: "Account holder", type: "person" },
      { key: "instruction", label: "After death", type: "select", options: options(o.digitalInstructions) },
      { key: "notes", label: "Notes", type: "textarea" },
    ];
  return [
    { key: "firstName", label: "First name" },
    { key: "lastName", label: "Last name" },
    { key: "organization", label: "Organization (for a charity or trust)" },
    { key: "role", label: "Role", type: "select", options: options(o.personRoles) },
    { key: "relationship", label: "Relationship" },
    { key: "notes", label: "Notes", type: "textarea" },
  ];
}

registerTab({
  id: "import",
  label: "Import data",
  icon: "file-up",
  order: 55,
  render: async (ctx) => {
    useStyles("estate-vault");
    const { hid, bundle: b, options: o } = ctx;
    const people = b.people;
    const clients = people.filter((p) => p.role === "client" || p.role === "spouse");
    const isAdmin = state.account?.role === "admin";
    const [ao, runs, county, plaidState] = await Promise.all([
      get("/estate/acquisition/options"),
      get(`/estate/households/${hid}/acquisitions`),
      get(`/estate/households/${hid}/county-records`),
      get(`/estate/households/${hid}/plaid`),
    ]);
    const base = `/estate/households/${hid}`;

    // ---------------------------------------------------------------- review
    const dupName = (p) => {
      const list = { asset: b.assets, debt: b.debts, digital: b.digital, person: people }[p.kind] || [];
      const r = list.find((x) => x.id === p.duplicateOf);
      if (!r) return "a record";
      return `“${p.kind === "person" ? fullName(r) : r.description || r.creditor || r.service}”`;
    };
    function openReview(run) {
      const body = h("div.modal-body.acq-review");
      const dlg = modal(run.label, body, { wide: true, drawer: true, subtitle: `${SOURCE_LABELS[run.source] ?? run.source} · ${fmtDay(run.createdAt.slice(0, 10))}${run.createdByName ? ` · ${run.createdByName}` : ""}` });
      dlg.addEventListener("close", () => ctx.reload());
      let current = run;
      const decide = async (decisions) => {
        const r = await post(`${base}/acquisitions/${current.id}/decide`, { decisions });
        if (r.errors?.length) toast(["Some items weren't saved", ...r.errors.map((e) => e.error)], { error: true });
        current = r;
        draw();
      };
      const editAccept = (p) =>
        recordDialog({
          title: `Edit, then accept: ${p.title}`,
          defs: defsFor(p.kind, o),
          record: p.data,
          ctx: { people },
          onSave: async (values) => {
            await decide([{ id: p.id, decision: "accepted", data: values }]);
          },
        });
      function draw() {
        const ps = current.proposals;
        const pending = ps.filter((p) => !p.decision);
        replace(
          body,
          current.error ? callout({ tone: "warning", title: "Nothing to review", body: current.error }) : null,
          current.facts?.length ? callout({ tone: "info", title: "Also found", body: current.facts.join(" ") }) : null,
          h(
            "div.acq-review-bar",
            h("span", `${current.counts.accepted} accepted · ${current.counts.rejected} rejected · ${current.counts.pending} to review`),
            h("span.spacer"),
            pending.length ? button(`Accept all ${pending.length}`, { size: "sm", variant: "primary", icon: "check", onclick: (e) => withLoading(e.currentTarget, () => decide(pending.map((p) => ({ id: p.id, decision: "accepted" })))) }) : null,
            pending.length ? button("Reject the rest", { size: "sm", onclick: (e) => withLoading(e.currentTarget, () => decide(pending.map((p) => ({ id: p.id, decision: "rejected" })))) }) : null,
            !current.counts.accepted
              ? button("Delete this import", {
                  size: "sm",
                  variant: "danger",
                  onclick: async () => {
                    if (!confirm("Delete this import and its suggestions? Nothing in the file changes.")) return;
                    await del(`${base}/acquisitions/${current.id}`);
                    dlg.close();
                    toast("Import deleted");
                  },
                })
              : null,
          ),
          ps.length
            ? h(
                "ol.acq-list",
                ps.map((p) =>
                  h(
                    "li.acq-item" + (p.decision ? `.is-${p.decision}` : ""),
                    h(
                      "div.acq-head",
                      pill(p.action === "update" ? `${KIND[p.kind]} update` : KIND[p.kind], p.action === "update" ? "info" : "brand"),
                      h("strong.acq-title", p.title || "(untitled)"),
                      confidencePill(p.confidence),
                      p.decision ? pill(p.decision === "accepted" ? "Accepted" : "Rejected", p.decision === "accepted" ? "success" : "neutral") : null,
                    ),
                    p.duplicateOf && !p.decision ? callout({ tone: "warning", body: `Looks like ${dupName(p)}, already in the file. Accepting adds a second record; reject it if it is the same.` }) : null,
                    details(p, people),
                    p.evidence ? h("blockquote.acq-evidence", h("span.field-label", "From the source: "), p.evidence) : null,
                    p.note ? h("p.acq-note", p.note) : null,
                    p.decision
                      ? null
                      : h(
                          "div.acq-actions",
                          button("Accept", { size: "sm", variant: "primary", icon: "check", onclick: (e) => withLoading(e.currentTarget, () => decide([{ id: p.id, decision: "accepted" }])) }),
                          button("Edit and accept", { size: "sm", icon: "pencil", onclick: () => editAccept(p) }),
                          button("Reject", { size: "sm", onclick: (e) => withLoading(e.currentTarget, () => decide([{ id: p.id, decision: "rejected" }])) }),
                        ),
                  ),
                ),
              )
            : null,
        );
      }
      draw();
    }
    const showRun = async (r) => {
      toast(r.status === "failed" ? ["Nothing found", r.error] : `${r.counts.total} suggestion${r.counts.total === 1 ? "" : "s"} to review`, { error: r.status === "failed" });
      openReview(r);
    };

    const pendingRuns = runs.filter((r) => r.status === "review");
    const queue = runs.length
      ? dataTable({
          rows: runs,
          label: "Imports",
          noun: ["import", "imports"],
          pageSize: 10,
          toolbar: false,
          columns: [
            { key: "label", label: "Import", render: (r) => h("div.vault-title", h("strong", r.label), h("span.muted", `${SOURCE_LABELS[r.source] ?? r.source} · ${fmtDay(r.createdAt.slice(0, 10))}${r.createdByName ? ` · ${r.createdByName}` : ""}`)) },
            { key: "status", label: "Status", render: (r) => pill(...(STATUS[r.status] ?? [r.status, "neutral"])) },
            { key: "n", label: "Suggestions", align: "right", render: (r) => (r.counts.total ? `${r.counts.accepted}/${r.counts.total} accepted` : "—") },
            { key: "_open", label: "", render: (r) => button(r.status === "review" ? "Review" : "Open", { size: "sm", variant: r.status === "review" ? "primary" : "secondary", onclick: () => openReview(r) }) },
          ],
        })
      : emptyState({ icon: "clipboard-list", title: "No imports yet", body: "Use one of the sources below. Each import waits here for review.", compact: true });

    // ---------------------------------------------------------------- CSV
    const csvSlot = h("div.acq-preview");
    const csvFile = h("input", { type: "file", accept: ".csv,text/csv" });
    const preset = select(ao.presets.map((p) => ({ value: p.id, label: p.label })), "generic");
    const presetHint = h("span.field-hint", ao.presets[0].hint);
    preset.addEventListener("change", () => (presetHint.textContent = ao.presets.find((p) => p.id === preset.value).hint));
    const inst = h("input", { placeholder: "If not in the file" });
    const asOf = h("input", { type: "date" });
    let csvText = null;
    let mapping = null;
    async function csvPreview(keepMapping) {
      const f = csvFile.files[0];
      if (!f) throw new Error("Choose a CSV file");
      csvText = await readText(f);
      const r = await post(`${base}/import/csv-preview`, { text: csvText, preset: preset.value, mapping: keepMapping ? mapping : undefined, institution: inst.value.trim(), asOf: asOf.value || null });
      mapping = { ...r.mapping };
      const colOpts = [{ value: "", label: "(none)" }, ...r.headers.filter(Boolean).map((x) => ({ value: x, label: x }))];
      const maps = ao.csvFields
        .filter((f) => preset.value === "positions" || !["symbol", "quantity"].includes(f))
        .map((f) => field(CSV_FIELD_LABELS[f] ?? f, select(colOpts, mapping[f] ?? "", { onchange: (e) => ((mapping[f] = e.target.value), withLoading(previewBtn, () => csvPreview(true))) })));
      replace(
        csvSlot,
        r.warnings.length ? callout({ tone: "warning", body: r.warnings.slice(0, 5).join(" ") }) : null,
        h("details.acq-mapping", { open: true }, h("summary", "Columns"), h("div.acq-map-grid", maps)),
        r.total
          ? h(
              "div",
              h("p.muted", `${r.total} account${r.total === 1 ? "" : "s"} found${r.skipped.length ? `, ${r.skipped.length} row${r.skipped.length === 1 ? "" : "s"} skipped` : ""}. First ${Math.min(r.total, 8)}:`),
              h(
                "ul.acq-mini",
                r.proposals.slice(0, 8).map((p) => h("li", pill(KIND[p.kind], "neutral"), " ", [p.data.description || p.data.creditor, p.data.institution].filter(Boolean).join(" · "), h("span.muted", " ", money(p.data.valueCents ?? p.data.balanceCents) || ""))),
              ),
              button("Send to review", {
                variant: "primary",
                icon: "clipboard-list",
                onclick: (e) => withLoading(e.currentTarget, async () => showRun(await post(`${base}/import/csv`, { text: csvText, preset: preset.value, mapping, filename: f.name, institution: inst.value.trim(), asOf: asOf.value || null }))),
              }),
            )
          : emptyState({ icon: "file-spreadsheet", title: "No accounts found", body: "Choose the columns above.", compact: true }),
      );
    }
    const previewBtn = button("Preview", { icon: "eye", onclick: (e) => withLoading(e.currentTarget, () => csvPreview(false).catch((x) => toast(x.message, { error: true }))) });
    const csvCard = card({
      title: "Spreadsheet (CSV)",
      subtitle: "Net-worth lists, account summaries, or a brokerage's positions download.",
      icon: "file-spreadsheet",
      body: h(
        "div.acq-form",
        h("div.estate-grid", field("File", csvFile, { className: "wide" }), h("label.field", h("span.field-label", "Layout"), preset, presetHint), field("Institution", inst), field("Values as of", asOf)),
        h("div.acq-buttons", previewBtn),
        csvSlot,
      ),
    });

    // ---------------------------------------------------------------- passwords
    const pwFile = h("input", { type: "file", accept: ".csv,.json,text/csv,application/json" });
    const pwOwner = select(personOptions(clients, "Not set"), clients[0]?.id ?? "");
    const keep = h("input", { type: "checkbox", disabled: !ao.canStoreSecrets });
    const pwCard = card({
      title: "Password manager export",
      subtitle: `${ao.passwordFormats.join(", ")}.`,
      icon: "key",
      body: h(
        "div.acq-form",
        callout({ tone: "warning", body: "These exports hold every password in plain text. Ask the client to delete the file from their computer and email once it is imported." }),
        h("div.estate-grid", field("Export file", pwFile), field("Whose accounts", pwOwner)),
        h(
          "label.estate-check",
          keep,
          h("span", "Keep the passwords, encrypted", ao.canStoreSecrets ? h("span.muted", " (each one is stored only when its account is accepted; every view is logged)") : h("span.muted", " (not available: ESTATE_DATA_KEY isn't set on the server)")),
        ),
        h(
          "div.acq-buttons",
          button("Import accounts", {
            variant: "primary",
            icon: "upload",
            onclick: (e) =>
              withLoading(e.currentTarget, async () => {
                const f = pwFile.files[0];
                if (!f) return toast("Choose the exported file", { error: true });
                try {
                  const r = await post(`${base}/import/passwords`, { text: await readText(f), keepPasswords: keep.checked, ownerPersonId: pwOwner.value ? Number(pwOwner.value) : null, filename: f.name });
                  pwFile.value = "";
                  showRun(r);
                } catch (x) {
                  toast(x.message, { error: true });
                }
              }),
          }),
        ),
      ),
    });

    // ---------------------------------------------------------------- documents
    const docFile = h("input", { type: "file", accept: ".pdf,.txt,application/pdf,text/plain" });
    const docKind = select([{ value: "", label: "Work it out" }, ...ao.documentKinds.map((k) => ({ value: k.id, label: k.label }))], "");
    let method = "rules";
    const aiNote = h("div");
    const methodCtl = ao.ai.enabled
      ? segmented(
          [
            { value: "rules", label: "Built-in rules" },
            { value: "ai", label: "AI reading" },
          ],
          "rules",
          (v) => {
            method = v;
            replace(aiNote, v === "ai" ? callout({ tone: "warning", title: "This sends the document's text to Anthropic", body: ao.ai.warning }) : null);
          },
          { label: "How to read it" },
        )
      : null;
    const docCard = card({
      title: "Read a document",
      subtitle: "Statements, life-insurance policies, deeds and earlier wills. The file is kept in the vault.",
      icon: "file-text",
      body: h(
        "div.acq-form",
        h("div.estate-grid", field("PDF or text file", docFile), field("What it is", docKind)),
        methodCtl ? field("How to read it", methodCtl) : h("p.muted.acq-small", ao.ai.keySet ? "AI reading is off. An administrator can turn it on below." : "Read with built-in rules: they look for the institution, account number, balances, dates, policy numbers, legal descriptions and names next to the usual labels."),
        aiNote,
        h("p.muted.acq-small", "Scanned pages (pictures of text) can't be read: this app doesn't do OCR."),
        h(
          "div.acq-buttons",
          button("Upload and read", {
            variant: "primary",
            icon: "file-up",
            onclick: (e) =>
              withLoading(e.currentTarget, async () => {
                const f = docFile.files[0];
                if (!f) return toast("Choose a file", { error: true });
                try {
                  const r = await sendFile(`${base}/import/document`, f, { documentKind: docKind.value, method });
                  docFile.value = "";
                  showRun(r);
                } catch (x) {
                  toast(x.message, { error: true });
                }
              }),
          }),
        ),
      ),
    });

    // ---------------------------------------------------------------- Plaid
    function plaidBody() {
      if (!plaidState.configured)
        return h(
          "div.acq-form",
          callout({ tone: "info", title: "Not configured", body: "Bank linking uses Plaid. Set PLAID_CLIENT_ID, PLAID_SECRET and PLAID_ENV on the server to turn it on." }),
        );
      const list = plaidState.items.length
        ? h(
            "ul.acq-mini",
            plaidState.items.map((it) =>
              h(
                "li",
                h("strong", it.institution || "Linked institution"),
                h("span.muted", ` · linked ${fmtDay(it.createdAt.slice(0, 10))}${it.lastPulledAt ? `, last read ${fmtDay(it.lastPulledAt.slice(0, 10))}` : ""} `),
                button("Unlink", {
                  size: "sm",
                  onclick: async () => {
                    if (!confirm("Unlink this bank? The records already in the file stay.")) return;
                    await del(`${base}/plaid/${it.id}`);
                    toast("Unlinked");
                    ctx.reload();
                  },
                }),
              ),
            ),
          )
        : null;
      return h(
        "div.acq-form",
        list,
        plaidState.pending
          ? callout({
              tone: "info",
              title: "Waiting for the client",
              body: h("span", "Send the client this link to sign in to their bank through Plaid: ", h("a", { href: plaidState.pending.hostedLinkUrl, target: "_blank", rel: "noopener" }, "Plaid link"), `. It expires ${new Date(plaidState.pending.expiration).toLocaleString("en-US")}.`),
            })
          : null,
        h(
          "div.acq-buttons",
          button(plaidState.pending ? "New link" : "Start a bank link", {
            icon: "landmark",
            onclick: (e) =>
              withLoading(e.currentTarget, async () => {
                try {
                  await post(`${base}/plaid/link`, {});
                  ctx.reload();
                } catch (x) {
                  toast(x.message, { error: true });
                }
              }),
          }),
          plaidState.pending
            ? button("Collect accounts", {
                variant: "primary",
                onclick: (e) =>
                  withLoading(e.currentTarget, async () => {
                    try {
                      showRun(await post(`${base}/plaid/collect`, {}));
                    } catch (x) {
                      toast(x.message, { error: true });
                    }
                  }),
              })
            : null,
          plaidState.items.length
            ? button("Refresh balances", {
                icon: "refresh-cw",
                onclick: (e) =>
                  withLoading(e.currentTarget, async () => {
                    try {
                      showRun(await post(`${base}/plaid/refresh`, {}));
                    } catch (x) {
                      toast(x.message, { error: true });
                    }
                  }),
              })
            : null,
        ),
      );
    }
    const plaidCard = card({ title: "Bank link (Plaid)", subtitle: "The client signs in to their bank on Plaid's page; balances, holdings and loans come back for review.", icon: "landmark", body: plaidBody() });

    // ---------------------------------------------------------------- county records
    const linkList = (c) =>
      h(
        "ul.acq-links",
        c.links.map((l) => h("li", h("a", { href: l.url, target: "_blank", rel: "noopener noreferrer" }, l.label), l.note ? h("span.muted", ` ${l.note}`) : null)),
      );
    function pasteBack(prop) {
      const text = h("textarea", { rows: 5, placeholder: "Paste the parcel page or the deed's text here, or fill in the boxes below" });
      const legal = h("textarea", { rows: 3 });
      const parcel = h("input", { value: prop.parcelId ?? "" });
      const value = h("input", { inputmode: "decimal", placeholder: "$0" });
      const src = h("input", { type: "url", placeholder: "https://…" });
      const err = h("p.error-text", { role: "alert" });
      const form = h(
        "form.estate-form.modal-body",
        h("div.estate-grid", field("Page text", text, { className: "wide", hint: "The legal description and parcel ID are picked out of it." }), field("Legal description", legal, { className: "wide", hint: "Typed here, it wins over the page text." }), field("Parcel ID", parcel), field("Appraised value", value), field("Copied from (web address)", src, { className: "wide" })),
        err,
        h("div.form-actions", h("span.spacer"), button("Cancel", { onclick: () => dlg.close() }), button("Send to review", { variant: "primary", type: "submit" })),
      );
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        err.textContent = "";
        try {
          const r = await post(`${base}/county-records`, { assetId: prop.id, text: text.value, legalDescription: legal.value, parcelId: parcel.value === (prop.parcelId ?? "") ? "" : parcel.value, appraisedValue: value.value, sourceUrl: src.value });
          dlg.close();
          showRun(r);
        } catch (x) {
          err.textContent = x.message;
        }
      });
      const dlg = modal(`County records: ${prop.description}`, form, { wide: true });
    }
    const countyCard = card({
      title: "County records",
      subtitle: "Look up parcels on the county's own site, then paste the legal description or parcel ID back here.",
      icon: "building-2",
      body: h(
        "div.acq-form",
        county.properties.length
          ? county.properties.map((p) =>
              h(
                "div.acq-property",
                h(
                  "div.acq-head",
                  h("strong", p.description),
                  h("span.muted", [p.county ? `${p.county} County` : "County not set", p.parcelId ? `parcel ${p.parcelId}` : null].filter(Boolean).join(" · ")),
                  p.hasLegalDescription ? pill("Legal description on file", "success") : pill("No legal description", "warning"),
                  h("span.spacer"),
                  button("Paste from county site", { size: "sm", icon: "clipboard-list", onclick: () => pasteBack(p) }),
                ),
                linkList(p),
              ),
            )
          : h("div", h("p.muted", "No real estate in the file yet. Add it on the Assets tab; the county's links will show here."), linkList(county.general)),
      ),
    });

    // ---------------------------------------------------------------- settings (admin)
    function settingsCard() {
      if (!isAdmin) return null;
      const ack = h("input", { type: "checkbox" });
      const quota = h("input", { type: "number", min: 10, step: 1, value: ao.vaultQuotaMb });
      return card({
        title: "Import settings",
        subtitle: "Firm-wide. Only administrators see this.",
        icon: "shield-check",
        body: h(
          "div.acq-form",
          h("h3.acq-h", "AI reading of documents"),
          ao.ai.enabled
            ? h(
                "div",
                callout({ tone: "warning", title: `On (model ${ao.ai.model})`, body: ao.ai.keySet ? "Documents read with AI are sent to Anthropic. Each one is logged." : "On, but ANTHROPIC_API_KEY isn't set on the server, so AI reading will fail." }),
                h("div.acq-buttons", button("Turn off", { onclick: async () => (await put("/estate/acquisition/settings", { aiEnabled: false }), toast("AI reading turned off"), ctx.reload()) })),
              )
            : h(
                "div",
                h("p.acq-warning", ao.ai.warning),
                h("label.estate-check", ack, h("span", "I have read this warning.")),
                h(
                  "div.acq-buttons",
                  button("Turn on AI reading", {
                    onclick: async () => {
                      if (!ack.checked) return toast("Tick the box to confirm you have read the warning", { error: true });
                      await put("/estate/acquisition/settings", { aiEnabled: true, acknowledged: true });
                      toast("AI reading turned on");
                      ctx.reload();
                    },
                  }),
                ),
              ),
          h("h3.acq-h", "Vault storage limit per client"),
          h(
            "div.acq-inline",
            field("Megabytes", quota),
            button("Save", {
              onclick: async () => {
                try {
                  await put("/estate/acquisition/settings", { vaultQuotaMb: Number(quota.value) });
                  toast("Saved");
                } catch (x) {
                  toast(x.message, { error: true });
                }
              },
            }),
          ),
        ),
      });
    }

    return h(
      "div.estate-stack.acq-page",
      pendingRuns.length ? callout({ tone: "warning", title: `${pendingRuns.length} import${pendingRuns.length === 1 ? "" : "s"} waiting for review`, body: "Nothing from an import is added to the file until it is accepted." }) : callout({ tone: "info", body: "Every import opens a review first. Nothing is added to the client file until you accept it, and each accepted record keeps where it came from." }),
      card({ title: "Imports", icon: "clipboard-list", flush: true, body: queue }),
      h("div.estate-cols", csvCard, docCard),
      h("div.estate-cols", pwCard, plaidCard),
      countyCard,
      settingsCard(),
    );
  },
});

const CSV_FIELD_LABELS = {
  description: "Account name",
  institution: "Institution",
  type: "Account type",
  value: "Balance or value",
  accountNumber: "Account number",
  owner: "Owner",
  asOf: "As-of date",
  notes: "Notes",
  symbol: "Symbol",
  quantity: "Quantity",
};
