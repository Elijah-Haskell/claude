// "Administration" tab: after a death or incapacity. Start an administration, choose the path
// (with Lawdesk's suggestion and its reasons), record each step as it happens (the timeline
// recalculates at once), keep the inventory with date-of-death values, the ledger (receipts,
// disbursements, creditor claims with their bar dates, distributions), a printable accounting, and
// the "who gets what" schedule.

import { h, replace, toast, modal, select } from "../../../dom.js";
import { get, post, patch, del } from "../../../api.js";
import { button, iconButton, card, pill, callout, emptyState, segmented, field, kv, useStyles } from "../../../ui/components.js";
import { dataTable } from "../../../ui/table.js";
import { registerTab } from "../registry.js";
import { fullName, money, fmtDay, label, recordDialog } from "../shared.js";
import { pathLabel, stepLabel } from "./timeline.js";

const LEDGER_LABELS = { receipt: "Receipts", disbursement: "Disbursements", claim: "Creditor claims", distribution: "Distributions", valuation: "Value changes" };
const LEDGER_ONE = { receipt: "receipt", disbursement: "disbursement", claim: "claim", distribution: "distribution", valuation: "value change" };
const CLAIM_TONES = { filed: "info", allowed: "warning", disallowed: "neutral", paid: "success", withdrawn: "neutral" };
const ADMIN_STATUSES = ["held", "located", "collected", "retitled", "sold", "distributed", "abandoned"];
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
const yesNo = (v) => (v === true ? "yes" : v === false ? "no" : "");

/** Start a death or incapacity administration for one of the clients. */
function startDialog(ctx, onDone, preset = {}) {
  const clients = ctx.bundle.people.filter((p) => p.role === "client" || p.role === "spouse");
  recordDialog({
    title: preset.kind === "incapacity" ? "Record an incapacity" : "Start an administration",
    defs: [
      { key: "personId", label: "Who", type: "select", options: clients.map((p) => ({ value: p.id, label: fullName(p) })), required: true },
      { key: "kind", label: "What happened", type: "select", options: [{ value: "death", label: "Died" }, { value: "incapacity", label: "Became incapacitated" }], required: true },
      { key: "date", label: "On", type: "date", required: true, hint: "The timeline starts from this date" },
    ],
    record: { personId: clients[0]?.id, kind: "death", date: today(), ...preset },
    onSave: async (v) => {
      await post(`/estate/households/${ctx.hid}/administrations`, { ...v, personId: Number(v.personId) });
      toast(["Administration started", "The timeline has been worked out from this date."]);
      await onDone();
    },
  });
}

/** Record a step (quick button or the general "Record an event" button). */
function eventDialog(ctx, a, step, onDone, existing = null) {
  const debts = ctx.bundle.debts.filter((d) => d.ownerPersonId === a.subjectPersonId || !d.ownerPersonId);
  const kinds = [...new Set([...(a.kind === "death" ? ["petition_filed", "order_fixing_hearing", "first_publication", "last_publication", "hearing_held", "letters_issued", "pr_qualified", "spousal_notice_sent", "inventory_filed", "creditor_actual_notice", "trusteeship_accepted", "trustee_knows_irrevocable", "trust_contest_notice_sent", "final_settlement_petition", "estate_closed"] : ["petition_filed", "emergency_guardian_appointed", "guardian_appointed", "conservator_appointed", "plan_filed", "inventory_filed", "court_order_on_assets", "trusteeship_accepted", "capacity_restored"])])];
  const others = ctx.otherTriggers ?? [];
  const kindOpts = [...kinds.map((k) => ({ value: k, label: stepLabel(k) })), ...others.map((t) => ({ value: "other:" + t, label: stepLabel(t), group: "Other steps" }))];
  const cur = existing ? (existing.kind === "other" ? "other:" + existing.details?.trigger : existing.kind) : step ? (step.kind === "other" ? "other:" + step.trigger : step.kind) : kinds[0];
  const kindSel = select(kindOpts, cur, { id: "ev-kind" });
  const date = h("input", { id: "ev-date", type: "date", value: existing?.onDate ?? today(), max: today() });
  const who = h("input", { id: "ev-who", type: "text", list: "ev-creditors", value: existing?.details?.creditor ?? existing?.details?.label ?? "" });
  const dl = h("datalist", { id: "ev-creditors" }, debts.map((d) => h("option", { value: d.creditor })));
  const of = select([{ value: "", label: "Work it out" }, { value: "guardian", label: "Guardian's plan" }, { value: "conservator", label: "Conservator's plan" }], existing?.details?.of ?? "", { id: "ev-of" });
  const notes = h("input", { id: "ev-notes", type: "text", value: existing?.details?.notes ?? "" });
  const whoField = field("Who", h("div", who, dl), { hint: "The creditor, person or newspaper this was about" });
  const ofField = field("Which plan", of);
  const sync = () => {
    const k = kindSel.value;
    whoField.hidden = !["creditor_actual_notice", "trust_contest_notice_sent", "other:contestant_notice_sent", "other:will_knowledge", "first_publication", "court_order_on_assets", "other:poa_account_received"].includes(k);
    ofField.hidden = k !== "plan_filed";
  };
  kindSel.addEventListener("change", sync);
  sync();
  const err = h("p.error-text", { role: "alert" });
  const form = h(
    "form.modal-body.estate-form",
    h("div.estate-grid", field("Step", kindSel, { required: true }), field("Date it happened", date, { required: true }), whoField, ofField, field("Note", notes, { className: "wide" })),
    callout({ tone: "info", body: "The timeline recalculates as soon as this is saved. For a date that hasn't happened yet, use What if on the Timeline tab." }),
    err,
    h(
      "div.form-actions",
      existing
        ? button("Delete", {
            variant: "danger",
            icon: "trash-2",
            onclick: async () => {
              if (!confirm("Delete this event? Items that depended on it will be marked as no longer applying.")) return;
              await del(`/estate/households/${ctx.hid}/events/${existing.id}`);
              dlg.close();
              toast("Event deleted; timeline updated");
              onDone();
            },
          })
        : null,
      h("span.spacer"),
      button("Cancel", { onclick: () => dlg.close() }),
      button(existing ? "Save" : "Record", { variant: "primary", type: "submit" }),
    ),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    err.textContent = "";
    const [kind, trigger] = kindSel.value.split(":");
    const details = { administrationId: a.id };
    if (trigger) details.trigger = trigger;
    if (!whoField.hidden && who.value.trim()) details[kind === "creditor_actual_notice" ? "creditor" : "label"] = who.value.trim();
    if (!ofField.hidden && of.value) details.of = of.value;
    if (notes.value.trim()) details.notes = notes.value.trim();
    try {
      if (existing) await patch(`/estate/households/${ctx.hid}/events/${existing.id}`, { kind, onDate: date.value, details });
      else await post(`/estate/households/${ctx.hid}/events`, { kind, onDate: date.value, personId: a.subjectPersonId, details });
      dlg.close();
      toast([`${stepLabel(trigger || kind)} recorded`, "The timeline has been recalculated."]);
      onDone();
    } catch (x) {
      err.textContent = x.message;
    }
  });
  const dlg = modal(existing ? "Edit event" : step ? stepLabel(step.trigger || step.kind) : "Record an event", form, { wide: true });
  date.focus();
}

function suggestionBox(s, current, kind) {
  if (!s) return null;
  const fitTone = { good: "success", possible: "info", no: "neutral" };
  const fitText = { good: "Fits", possible: "Possible", no: "Doesn't fit" };
  return h(
    "div.adm-suggest",
    h("p.adm-suggest-head", h("strong", "Suggested: ", pathLabel(s.suggested, kind)), s.suggested === current ? pill("Chosen", "success") : null),
    h("ul.adm-reasons", s.reasons.map((r) => h("li", r))),
    h(
      "table.adm-options",
      h("tbody", s.options.map((o) => h("tr" + (o.path === current ? ".current" : ""), h("th", { scope: "row" }, pathLabel(o.path, kind)), h("td", pill(fitText[o.fit], fitTone[o.fit])), h("td.muted", o.why)))),
    ),
    h("p.muted.small", "A suggestion from the facts on file, not a rule. The attorney decides."),
  );
}

function setupCard(ctx, d, reload) {
  const a = d.administration;
  const people = ctx.bundle.people;
  const f = a.factOverrides || {};
  const paths = a.kind === "death" ? ["undecided", "non_probate_only", "small_estate_affidavit", "refusal_of_letters", "determination_of_descent", "simplified", "supervised", "trust_administration"] : ["undecided", "trust_administration", "guardianship_conservatorship"];
  const edit = () =>
    recordDialog({
      title: "Administration details",
      defs: [
        { key: "path", label: "Path", type: "select", options: paths.map((p) => ({ value: p, label: pathLabel(p, a.kind) })), required: true, wide: true, hint: `Suggested: ${pathLabel(d.suggestion.suggested, a.kind)}` },
        { key: "fiduciaryPersonId", label: a.kind === "death" ? "Personal representative" : "Agent / fiduciary", type: "person" },
        { key: "courtCounty", label: "Court county" },
        { key: "caseNumber", label: "Case number" },
        { key: "hasWill", label: "Is there a will?", type: "select", options: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }], blank: "Not known" },
        a.kind === "death" ? { key: "estateTaxReturnRequired", label: "Federal Form 706 required?", type: "select", options: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }], blank: "Not assessed" } : null,
        { key: "survivingSpouse", label: "Surviving spouse?", type: "select", options: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }], blank: "Work it out from the file" },
        { key: "trustExists", label: "Revocable trust?", type: "select", options: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }], blank: "Work it out from the file" },
        a.kind === "death" ? { key: "taxYearEnd", label: "Estate's first tax year ends", type: "date", hint: "Blank = calendar year (Dec 31)" } : null,
        { key: "notes", label: "Notes", type: "textarea" },
      ].filter(Boolean),
      record: { ...a, hasWill: yesNo(a.hasWill), estateTaxReturnRequired: yesNo(a.estateTaxReturnRequired), survivingSpouse: yesNo(f.survivingSpouse), trustExists: yesNo(f.trustExists), taxYearEnd: f.taxYearEnd },
      ctx: { people },
      onSave: async (v) => {
        const tri = (x) => (x === "yes" ? true : x === "no" ? false : null);
        await patch(`/estate/households/${ctx.hid}/administrations/${a.id}`, {
          path: v.path,
          fiduciaryPersonId: v.fiduciaryPersonId,
          courtCounty: v.courtCounty,
          caseNumber: v.caseNumber,
          hasWill: tri(v.hasWill),
          estateTaxReturnRequired: a.kind === "death" ? tri(v.estateTaxReturnRequired) : undefined,
          notes: v.notes,
          facts: { survivingSpouse: tri(v.survivingSpouse), trustExists: tri(v.trustExists), taxYearEnd: v.taxYearEnd || null },
        });
        toast(["Saved", "The timeline has been recalculated."]);
        await reload();
      },
    });
  const c = d.close?.chosen;
  return card({
    title: a.kind === "death" ? `Estate of ${a.subjectName}` : `Incapacity: ${a.subjectName}`,
    subtitle: a.kind === "death" ? `Died ${fmtDay(a.date)}` : `Incapacitated from ${fmtDay(a.date)}`,
    icon: a.kind === "death" ? "landmark" : "shield-check",
    actions: [a.status === "closed" ? pill(`Closed ${fmtDay(a.closedOn)}`, "neutral") : pill("Open", "info"), button("Edit", { size: "sm", icon: "pencil", onclick: edit })],
    body: h(
      "div.adm-setup",
      kv([
        ["Path", h("strong", pathLabel(a.path, a.kind))],
        [a.kind === "death" ? "Personal representative" : "Agent / fiduciary", a.fiduciaryName],
        ["Court", [a.courtCounty ? `${a.courtCounty} County District Court` : null, a.caseNumber ? `Case ${a.caseNumber}` : null].filter(Boolean).join(", ")],
        ["Will", a.hasWill === true ? "Yes" : a.hasWill === false ? "No" : "Not known"],
        a.kind === "death" ? ["Form 706", a.estateTaxReturnRequired === true ? "Required" : a.estateTaxReturnRequired === false ? "Not required" : "Not assessed"] : null,
        c ? ["Earliest close", h("span", c.earliestOn ? h("strong", fmtDay(c.earliestOn)) : "—", c.projected ? h("span.muted", " (projected)") : null, h("span.muted.small.block", c.basis))] : null,
      ]),
      suggestionBox(d.suggestion, a.path, a.kind),
    ),
  });
}

function eventsCard(ctx, d, reload) {
  const a = d.administration;
  const quick = d.nextSteps.slice(0, 8);
  return card({
    title: "Steps recorded",
    subtitle: "Record each step as it happens: the timeline adapts",
    icon: "history",
    actions: button("Record an event", { size: "sm", icon: "plus", variant: "primary", onclick: () => eventDialog(ctx, a, null, reload) }),
    body: h(
      "div",
      quick.length
        ? h(
            "div.adm-quick",
            h("span.muted.small", "Next steps:"),
            quick.map((s) => button(s.label, { size: "sm", icon: "plus", onclick: () => eventDialog(ctx, a, s, reload) })),
          )
        : null,
      d.events.length
        ? h(
            "ol.adm-events",
            [...d.events]
              .reverse()
              .map((e) =>
                h(
                  "li",
                  h("span.adm-ev-date", fmtDay(e.onDate)),
                  h("span.adm-ev-label", stepLabel(e.kind === "other" ? e.details?.trigger : e.kind), e.details?.creditor || e.details?.label ? h("span.muted", ` · ${e.details.creditor || e.details.label}`) : null, e.details?.newspaper ? h("span.muted", ` · ${e.details.newspaper}`) : null, e.details?.notes ? h("span.muted", ` · ${e.details.notes}`) : null),
                  h("span.muted.small", e.recordedBy ? `by ${e.recordedBy}` : ""),
                  iconButton("pencil", "Edit event", { size: "sm", onclick: () => eventDialog(ctx, a, null, reload, e) }),
                ),
              ),
          )
        : emptyState({ icon: "history", title: "No steps recorded yet", compact: true }),
    ),
  });
}

function inventoryCard(ctx, d, reload) {
  const inv = d.inventory;
  const editValue = (r) =>
    recordDialog({
      title: `Date-of-death value: ${r.description}`,
      defs: [
        { key: "dodValueCents", label: "Value at date of death", type: "money", required: true },
        { key: "dodValueSource", label: "Source of the value", hint: "Statement, appraisal, realtor opinion…" },
        { key: "adminStatus", label: "Status", type: "select", options: ADMIN_STATUSES.map((s) => ({ value: s, label: label(s) })) },
      ],
      record: r,
      onSave: async (v) => {
        await patch(`/estate/households/${ctx.hid}/assets/${r.id}`, v);
        toast("Value saved");
        await reload();
      },
    });
  const table = dataTable({
    rows: inv.assets,
    label: "Inventory",
    noun: ["asset", "assets"],
    toolbar: false,
    groupBy: (r) => (r.probate ? "Through probate" : "Outside probate"),
    groupOrder: ["Through probate", "Outside probate"],
    columns: [
      { key: "desc", label: "Asset", render: (r) => h("span", r.description, r.institution ? h("span.muted", ` · ${r.institution}`) : null, r.accountLast4 ? h("span.muted", ` ••${r.accountLast4}`) : null) },
      { key: "how", label: "How it passes", render: (r) => h("span", r.how, r.passesTo?.length ? h("span.muted.small.block", "To " + r.passesTo.join(", ")) : null) },
      { key: "value", label: "Date-of-death value", align: "right", render: (r) => (r.dodValueCents != null ? h("span", money(r.dodValueCents), r.dodValueSource ? h("span.muted.small.block", r.dodValueSource) : null) : h("span.muted", `${money(r.valueCents) || "—"} (estimate)`)) },
      { key: "status", label: "Status", render: (r) => pill(label(r.adminStatus), r.adminStatus === "held" ? "neutral" : ["distributed", "retitled", "collected"].includes(r.adminStatus) ? "success" : "info") },
      { key: "_e", label: "", render: (r) => iconButton("pencil", `Edit value of ${r.description}`, { size: "sm", onclick: () => editValue(r) }) },
    ],
  });
  return card({
    title: "Inventory",
    subtitle: "What the person owned, how each item passes, and its value at the date of death",
    icon: "wallet",
    flush: true,
    actions: [pill(`Probate ${money(inv.probateCents) || "$0"}`, "warning"), pill(`Outside probate ${money(inv.nonProbateCents) || "$0"}`, "success")],
    body: h("div", inv.missingValues ? h("div.adm-pad", callout({ tone: "info", body: `${inv.missingValues} asset${inv.missingValues > 1 ? "s" : ""} still need a date-of-death value; the last known value is used until then.` })) : null, inv.assets.length ? table : emptyState({ icon: "wallet", title: "No assets in this person's name", body: "Add them on the Assets & debts tab.", compact: true })),
  });
}

function ledgerCard(ctx, d, reload, state) {
  const a = d.administration;
  const people = ctx.bundle.people;
  const assets = d.inventory.assets;
  const base = `/estate/households/${ctx.hid}/administrations/${a.id}/ledger`;
  const kind = state.ledgerKind;
  const rows = d.ledger.filter((l) => l.kind === kind);
  const defs = [
    { key: "onDate", label: kind === "claim" ? "Date presented" : "Date", type: "date", required: true },
    { key: "amountCents", label: kind === "valuation" ? "Change in value (negative for a loss)" : "Amount", type: "money", required: true },
    { key: "party", label: { receipt: "Received from", disbursement: "Paid to", claim: "Creditor", distribution: "Beneficiary (if not listed)", valuation: "Reason" }[kind] },
    kind === "distribution" ? { key: "partyPersonId", label: "Beneficiary", type: "person" } : null,
    ["receipt", "distribution", "valuation"].includes(kind) ? { key: "assetId", label: "Asset", type: "select", options: assets.map((x) => ({ value: x.id, label: x.description })), blank: "—" } : null,
    kind === "claim" ? { key: "claimStatus", label: "Claim status", type: "select", options: ["filed", "allowed", "disallowed", "paid", "withdrawn"].map((s) => ({ value: s, label: label(s) })), required: true } : null,
    { key: "memo", label: "Memo", type: "textarea" },
  ].filter(Boolean);
  const open = (rec = null) =>
    recordDialog({
      title: rec ? `Edit ${LEDGER_ONE[kind]}` : `Add ${LEDGER_ONE[kind]}`,
      defs,
      record: rec ?? { onDate: today(), claimStatus: "filed" },
      ctx: { people },
      onSave: async (v) => {
        const body = { ...v, kind, assetId: v.assetId ? Number(v.assetId) : null };
        if (rec) await patch(`${base}/${rec.id}`, body);
        else await post(base, body);
        toast(rec ? "Saved" : `${LEDGER_ONE[kind][0].toUpperCase()}${LEDGER_ONE[kind].slice(1)} added`);
        await reload();
      },
      onDelete: rec
        ? async () => {
            await del(`${base}/${rec.id}`);
            toast("Deleted");
            await reload();
          }
        : null,
    });
  const name = (r) => (r.partyPersonId ? fullName(people.find((p) => p.id === r.partyPersonId)) : r.party) || "—";
  const columns = [
    { key: "date", label: "Date", render: (r) => fmtDay(r.onDate), sort: (r) => r.onDate },
    { key: "party", label: kind === "claim" ? "Creditor" : "Who", render: name },
    { key: "memo", label: "Memo", render: (r) => h("span.muted", r.memo || "") },
    kind === "claim" ? { key: "status", label: "Status", render: (r) => pill(label(r.claimStatus), CLAIM_TONES[r.claimStatus] || "neutral") } : null,
    kind === "claim"
      ? {
          key: "bar",
          label: "Bar date",
          render: (r) => h("span", r.barOn ? fmtDay(r.barOn) : "—", r.timely === false ? pill("Late", "danger") : r.timely ? pill("In time", "success") : null, h("span.muted.small.block", r.barBasis)),
        }
      : null,
    { key: "amt", label: "Amount", align: "right", render: (r) => money(r.amountCents), sort: (r) => r.amountCents },
    { key: "_e", label: "", render: (r) => iconButton("pencil", "Edit entry", { size: "sm", onclick: () => open(r) }) },
  ].filter(Boolean);
  const total = rows.reduce((s, r) => s + r.amountCents, 0);
  return card({
    title: "Ledger",
    subtitle: "The estate's books. Money is recorded to the cent.",
    icon: "receipt",
    flush: true,
    actions: button(`Add ${LEDGER_ONE[kind]}`, { size: "sm", variant: "primary", icon: "plus", onclick: () => open() }),
    body: h(
      "div",
      h(
        "div.adm-pad",
        segmented(
          Object.entries(LEDGER_LABELS).map(([value, lbl]) => ({ value, label: lbl, count: d.ledger.filter((l) => l.kind === value).length })),
          kind,
          (v) => ((state.ledgerKind = v), state.redraw()),
          { label: "Ledger section" },
        ),
      ),
      kind === "claim" ? h("div.adm-pad", h("p.muted.small", "Bar dates come from the timeline: four months after first publication, or 30 days after actual notice to that creditor if later (K.S.A. 59-2239(1)). Paid claims count as disbursements in the accounting.")) : null,
      rows.length ? dataTable({ rows, columns, label: LEDGER_LABELS[kind], noun: [LEDGER_ONE[kind], LEDGER_LABELS[kind].toLowerCase()], toolbar: false }) : emptyState({ icon: "receipt", title: `No ${LEDGER_LABELS[kind].toLowerCase()} yet`, compact: true }),
      rows.length ? h("p.adm-total", `Total: `, h("strong", money(total) || "$0")) : null,
    ),
  });
}

function accountingTable(acct) {
  const line = (lbl, v, sign = "", strong = false) => h("tr" + (strong ? ".total" : ""), h("th", { scope: "row" }, lbl), h("td", sign ? `${sign} ` : ""), h("td.adm-num", money(v) || "$0"));
  return h(
    "table.adm-acct",
    h(
      "tbody",
      line("Opening inventory (probate assets at date of death)", acct.openingCents),
      acct.adjustmentsCents ? line("Changes in value", acct.adjustmentsCents, acct.adjustmentsCents < 0 ? "−" : "+") : null,
      line("Receipts", acct.receiptsCents, "+"),
      line("Disbursements", acct.disbursementsCents, "−"),
      line("Creditor claims paid", acct.claimsPaidCents, "−"),
      line("Distributions", acct.distributionsCents, "−"),
      line("On hand", acct.onHandCents, "=", true),
    ),
  );
}

function accountingCard(ctx, d) {
  const acct = d.accounting;
  const a = d.administration;
  const print = () => {
    const w = window.open("", "_blank", "noopener=no,width=820,height=900");
    if (!w) return toast("Allow pop-ups to print", { error: true });
    const doc = w.document;
    doc.title = `Accounting: ${a.subjectName}`;
    const style = doc.createElement("style");
    style.textContent = "body{font:14px/1.5 Georgia,serif;margin:40px;color:#111}h1{font-size:20px;margin:0}h2{font-size:15px;margin:24px 0 8px}table{border-collapse:collapse;width:100%}th,td{padding:6px 8px;border-bottom:1px solid #ccc;text-align:left;vertical-align:top}td.num{text-align:right;white-space:nowrap}tr.total th,tr.total td{font-weight:bold;border-top:2px solid #111}p.small{font-size:12px;color:#555}";
    doc.head.append(style);
    const el = (tag, text) => Object.assign(doc.createElement(tag), { textContent: text });
    doc.body.append(
      el("h1", a.kind === "death" ? `Estate of ${a.subjectName}, deceased` : `${a.subjectName}`),
      el("p", [a.courtCounty ? `${a.courtCounty} County, Kansas` : null, a.caseNumber ? `Case ${a.caseNumber}` : null, `Accounting as of ${fmtDay(today())}`].filter(Boolean).join(" · ")),
      el("h2", "Summary"),
      doc.importNode(accountingTable(acct), true),
    );
    const sec = (title, rows, cols) => {
      if (!rows.length) return;
      const t = doc.createElement("table");
      const head = doc.createElement("tr");
      cols.forEach(([h1]) => head.append(el("th", h1)));
      t.append(head);
      for (const r of rows) {
        const tr = doc.createElement("tr");
        cols.forEach(([, f, num]) => {
          const td = el("td", f(r));
          if (num) td.className = "num";
          tr.append(td);
        });
        t.append(tr);
      }
      doc.body.append(el("h2", title), t);
    };
    sec("Inventory (probate)", d.inventory.assets.filter((x) => x.probate), [["Asset", (x) => x.description], ["Source of value", (x) => x.dodValueSource || (x.estimated ? "Estimate" : "")], ["Value", (x) => money(x.inventoryCents), true]]);
    for (const k of ["receipt", "disbursement", "claim", "distribution", "valuation"])
      sec(LEDGER_LABELS[k], d.ledger.filter((l) => l.kind === k), [["Date", (l) => fmtDay(l.onDate)], ["Who", (l) => (l.partyPersonId ? fullName(ctx.bundle.people.find((p) => p.id === l.partyPersonId)) : l.party) || ""], ["Memo", (l) => [l.memo, l.claimStatus ? label(l.claimStatus) : null].filter(Boolean).join(" · ")], ["Amount", (l) => money(l.amountCents), true]]);
    doc.body.append(el("p", ""), Object.assign(el("p", "Prepared with Lawdesk from the firm's records. Review before filing."), { className: "small" }));
    setTimeout(() => w.print(), 200);
  };
  return card({
    title: "Accounting",
    subtitle: "Opening inventory + receipts − disbursements − distributions = on hand",
    icon: "scale",
    actions: button("Print", { size: "sm", icon: "file-text", onclick: print }),
    body: h(
      "div",
      accountingTable(acct),
      acct.claimsPendingCents ? h("p.muted.small", `Claims filed or allowed but not yet paid: ${money(acct.claimsPendingCents)}.`) : null,
    ),
  });
}

function distributionCard(ctx, d) {
  const dist = d.distribution;
  if (!dist) return null;
  const rows = dist.beneficiaries;
  return card({
    title: "Who gets what",
    subtitle: "From the plan's gifts and the beneficiary designations on file",
    icon: "gift",
    flush: true,
    body: h(
      "div",
      dist.note ? h("div.adm-pad", callout({ tone: "warning", body: dist.note })) : null,
      rows.length
        ? dataTable({
            rows,
            rowKey: (r) => r.key,
            label: "Who gets what",
            noun: ["beneficiary", "beneficiaries"],
            toolbar: false,
            columns: [
              { key: "name", label: "Beneficiary", render: (r) => r.name || "—" },
              { key: "np", label: "Outside probate", align: "right", render: (r) => money(r.nonProbateCents) || "—" },
              { key: "p", label: "Under the will", align: "right", render: (r) => money(r.probateCents) || "—" },
              { key: "dist", label: "Distributed so far", align: "right", render: (r) => money(r.distributedCents) || "—" },
              { key: "rem", label: "Still to distribute", align: "right", render: (r) => (r.remainingCents ? h("strong", money(r.remainingCents)) : "—") },
            ],
          })
        : emptyState({ icon: "gift", title: "No gifts or designations recorded", compact: true }),
      h(
        "div.adm-pad.adm-dist-detail",
        dist.probateGifts.length ? h("div", h("h3", "Under the will"), h("ul", dist.probateGifts.map((g) => h("li", h("strong", g.name || "—"), `: ${g.description}`, g.cents ? ` (${money(g.cents)})` : "", g.conditions ? h("span.muted", ` · ${g.conditions}`) : null)))) : null,
        dist.nonProbate.length ? h("div", h("h3", "Outside probate"), h("ul", dist.nonProbate.map((n) => h("li", h("strong", n.name), `: ${n.asset}`, n.pct != null ? ` (${n.pct}%)` : "", ` · ${money(n.cents)}`, h("span.muted", ` · ${n.how}`))))) : null,
        h("p.muted.small", `Residue (estimated): ${money(dist.residueCents) || "$0"}. ${dist.residueBasis}`),
      ),
    ),
  });
}

registerTab({
  id: "administration",
  label: "Administration",
  icon: "landmark",
  order: 70,
  count: null,
  render: async (ctx) => {
    useStyles("estate-admin");
    const root = h("div.estate-stack.adm-page");
    const state = { aid: null, ledgerKind: "claim", redraw: null };
    let list = await get(`/estate/households/${ctx.hid}/administrations`);
    const actx = { hid: ctx.hid, get bundle() {
      return ctx.bundle;
    }, otherTriggers: list.otherTriggers };
    async function load() {
      list = await get(`/estate/households/${ctx.hid}/administrations`);
      draw(state.aid ? await get(`/estate/households/${ctx.hid}/administrations/${state.aid}`) : null);
    }
    const reload = async () => {
      // Refresh the client file (assets, people) as well as this tab.
      const b = await get(`/estate/households/${ctx.hid}`);
      Object.assign(ctx.bundle, b);
      await load();
    };
    function draw(d) {
      const admins = list.administrations;
      const clients = ctx.bundle.people.filter((p) => p.role === "client" || p.role === "spouse");
      const living = clients.filter((p) => !p.deceasedOn);
      if (!admins.length) {
        replace(
          root,
          emptyState({
            icon: "landmark",
            title: "No administration yet",
            body: living.length ? "When a client dies or becomes incapacitated, record it here. Lawdesk suggests a path from the assets on file and starts the timeline." : null,
            action: living.length ? h("div.row-actions", button("Record a death", { variant: "primary", icon: "plus", onclick: () => startDialog(actx, ctx.reload) }), button("Record an incapacity", { icon: "plus", onclick: () => startDialog(actx, ctx.reload, { kind: "incapacity" }) })) : null,
          }),
        );
        return;
      }
      if (!d) return;
      state.redraw = () => draw(d);
      const switcher =
        admins.length > 1
          ? segmented(
              admins.map((a) => ({ value: a.id, label: `${a.subjectName}: ${a.kind === "death" ? "estate" : "incapacity"}` })),
              state.aid,
              async (v) => {
                state.aid = Number(v);
                draw(await get(`/estate/households/${ctx.hid}/administrations/${state.aid}`));
              },
              { label: "Administration" },
            )
          : null;
      replace(
        root,
        h(
          "div.adm-top",
          switcher,
          h("span.spacer"),
          living.length ? button("Record a death or incapacity", { size: "sm", variant: "ghost", icon: "plus", onclick: () => startDialog(actx, ctx.reload) }) : null,
          button("Open timeline", { size: "sm", icon: "calendar-clock", href: `#/estate/${ctx.hid}/timeline` }),
        ),
        h("div.adm-cols", setupCard(actx, d, reload), eventsCard(actx, d, reload)),
        d.administration.kind === "death" ? inventoryCard(actx, d, reload) : null,
        ledgerCard(actx, d, reload, state),
        accountingCard(actx, d),
        distributionCard(actx, d),
        h("p.muted.small", d.disclaimer),
      );
    }
    if (list.administrations.length) {
      state.aid = (list.administrations.find((a) => a.status === "open") ?? list.administrations[0]).id;
      draw(await get(`/estate/households/${ctx.hid}/administrations/${state.aid}`));
    } else draw(null);
    return root;
  },
});

