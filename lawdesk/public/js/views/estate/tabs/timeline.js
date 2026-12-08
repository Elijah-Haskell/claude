// "Timeline" tab: the adaptive timeline. Every deadline, earliest date and reminder that applies
// to this file, worked out from the recorded events (GET /estate/households/:hid/timeline?all=1),
// grouped by month with a "today" marker. Items can be marked done / not applicable / waived,
// turned into Lawdesk tasks, and put on the calendar. "What if" shows projected dates for a
// hypothetical next step without saving anything.

import { h, replace, toast, modal, select } from "../../../dom.js";
import { get, post, del } from "../../../api.js";
import { button, iconButton, card, pill, callout, emptyState, segmented, field, useStyles, withLoading } from "../../../ui/components.js";
import { menu } from "../../../ui/popover.js";
import { icon } from "../../../ui/icons.js";
import { registerTab } from "../registry.js";
import { fmtDay, fullName, recordDialog } from "../shared.js";

export const PATH_LABELS = {
  undecided: "Not decided yet",
  non_probate_only: "Non-probate transfers only",
  small_estate_affidavit: "Small estate affidavit (K.S.A. 59-1507b)",
  refusal_of_letters: "Refusal of letters (K.S.A. 59-2287)",
  determination_of_descent: "Determination of descent (K.S.A. 59-2250)",
  simplified: "Simplified administration (K.S.A. 59-3201 et seq.)",
  supervised: "Supervised administration",
  trust_administration: "Trust administration",
  guardianship_conservatorship: "Guardianship / conservatorship",
};
export const pathLabel = (p, kind = "death") => (kind === "incapacity" && p === "undecided" ? "Powers of attorney (no court case yet)" : PATH_LABELS[p] ?? p);

export const STEP_LABELS = {
  death: "Death",
  incapacity: "Incapacity",
  capacity_restored: "Capacity restored",
  marriage: "Marriage",
  divorce: "Divorce",
  birth_or_adoption: "Birth or adoption",
  moved_state: "Moved to another state",
  asset_change: "Asset change",
  petition_filed: "Petition filed",
  order_fixing_hearing: "Order fixing hearing",
  first_publication: "First publication",
  last_publication: "Last publication",
  hearing_held: "Hearing held",
  letters_issued: "Letters issued",
  pr_qualified: "Executor/administrator qualified",
  spousal_notice_sent: "Elective-share notice to spouse",
  inventory_filed: "Inventory filed",
  creditor_actual_notice: "Actual notice to a creditor",
  trusteeship_accepted: "Trusteeship accepted",
  trustee_knows_irrevocable: "Trustee learned trust is irrevocable",
  trust_contest_notice_sent: "Trust contest notice sent",
  guardian_appointed: "Guardian appointed",
  conservator_appointed: "Conservator appointed",
  emergency_guardian_appointed: "Emergency guardian appointed",
  plan_filed: "Plan filed",
  court_order_on_assets: "Court order on assets",
  final_settlement_petition: "Final settlement petition",
  estate_closed: "Estate closed",
  will_filed_59_618a: "Will filed under 59-618a",
  will_knowledge: "Beneficiary learned of withheld will",
  hearing_notice_mailed: "Hearing notice mailed",
  contestant_notice_sent: "Contestant notified trustee",
  poa_account_received: "Agent's full account received",
  extension_4768_filed: "Form 4768 extension filed",
  form_706_filed: "Form 706 filed",
  form_1041_filed: "Form 1041 filed",
  form_8855_filed: "Form 8855 filed",
  final_1040_filed: "Final Form 1040 filed",
  form_56_filed: "Form 56 filed",
  ein_obtained: "EIN obtained",
  ssa_notified: "Social Security notified",
  prompt_assessment_request: "Form 4810 received by IRS",
  discharge_request: "Form 5495 received by IRS",
  estate_tax_final_determination: "Final estate tax determination",
};
export const stepLabel = (k) => STEP_LABELS[k] ?? String(k).replace(/_/g, " ");

const CATS = { court: "Court", tax: "Tax", fiduciary: "Fiduciary duties", others: "Other people's deadlines", planning: "Plan upkeep" };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const days = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** Where an item stands today: { tone, text, overdue }. */
export function itemState(it, today) {
  if (it.stale) return { tone: "neutral", text: "No longer applies" };
  if (it.status === "done") return { tone: "success", text: it.doneOn ? `Done ${fmtDay(it.doneOn)}` : "Done" };
  if (it.status === "waived") return { tone: "neutral", text: "Waived" };
  if (it.status === "not_applicable") return { tone: "neutral", text: "Not applicable" };
  if (it.kind === "note") return { tone: "warning", text: "Check with counsel" };
  if (it.kind === "check") return { tone: "info", text: "Check" };
  if (it.kind === "asap") return { tone: it.earliestOn && it.earliestOn <= today ? "warning" : "info", text: "As soon as possible" };
  if (it.dueOn) {
    const d = days(today, it.dueOn);
    if (d < 0) return it.own === false ? { tone: "neutral", text: `Closed ${plural(-d, "day")} ago` } : { tone: "danger", text: `Overdue ${plural(-d, "day")}`, overdue: true };
    if (d === 0) return { tone: "warning", text: "Due today" };
    return { tone: d <= 14 ? "warning" : "info", text: it.own === false ? `Closes in ${plural(d, "day")}` : `${plural(d, "day")} left` };
  }
  if (it.earliestOn) {
    const d = days(today, it.earliestOn);
    return d <= 0 ? { tone: "success", text: "Can happen now" } : { tone: "info", text: `Not for ${plural(d, "day")}` };
  }
  return { tone: "neutral", text: "Open" };
}

function windowText(it) {
  if (it.kind === "earliest") return it.earliestOn ? `Not before ${fmtDay(it.earliestOn)}` : "";
  if (it.kind === "asap") return it.earliestOn ? `As soon as possible (from ${fmtDay(it.earliestOn)})` : "As soon as possible";
  if (it.earliestOn && it.dueOn) return `${fmtDay(it.earliestOn)} → ${fmtDay(it.dueOn)}`;
  if (it.dueOn) return `${it.own === false ? "Window closes" : "Due"} ${fmtDay(it.dueOn)}`;
  return "";
}

function statusDialog(ctx, it, status, onDone) {
  const titles = { done: "Mark done", not_applicable: "Mark not applicable", waived: "Mark waived", open: "Reopen" };
  const note = h("textarea", { id: "tl-note", rows: 3, value: it.note ?? "" });
  const doneOn = h("input", { id: "tl-done-on", type: "date", value: ctx.today });
  const err = h("p.error-text", { role: "alert" });
  const form = h(
    "form.modal-body.estate-form",
    h("p.muted", it.title),
    status === "done" ? field("Done on", doneOn) : null,
    field(status === "done" || status === "open" ? "Note (optional)" : "Why? (required)", note, { required: status === "waived" || status === "not_applicable" }),
    status === "waived" ? callout({ tone: "warning", body: "Waiving a deadline is a legal judgment: only an attorney can do it, and the note is kept on the file." }) : null,
    err,
    h("div.form-actions", h("span.spacer"), button("Cancel", { onclick: () => dlg.close() }), button(titles[status], { variant: "primary", type: "submit" })),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await post(`/estate/households/${ctx.hid}/timeline/${it.id}/status`, { status, note: note.value, doneOn: doneOn.value });
      dlg.close();
      toast(`${titles[status]}: ${it.title}`);
      onDone();
    } catch (x) {
      err.textContent = x.message;
    }
  });
  const dlg = modal(titles[status], form);
  note.focus();
}

function itemRow(ctx, it, today, redraw) {
  const st = itemState(it, today);
  const date = it.dueOn ?? it.earliestOn;
  const d = date ? new Date(date + "T12:00:00Z") : null;
  const finished = ["done", "waived", "not_applicable"].includes(it.status) || it.stale;
  const actions = [];
  if (it.id && !it.stale) {
    if (it.status === "open")
      actions.push(
        button("Done", { size: "sm", icon: "check", onclick: () => statusDialog(ctx, it, "done", redraw), "aria-label": `Mark done: ${it.title}` }),
      );
    if (it.status === "open" && (it.dueOn || it.earliestOn))
      actions.push(
        it.taskId
          ? button(it.taskStatus === "done" ? "Task done" : "Task", { size: "sm", variant: "ghost", icon: "list-todo", href: "#/my", title: "Open in My tasks" })
          : button("Add to tasks", {
              size: "sm",
              variant: "ghost",
              icon: "list-todo",
              onclick: (e) =>
                withLoading(e.currentTarget, async () => {
                  await post(`/estate/households/${ctx.hid}/timeline/${it.id}/task`);
                  toast(["Task added", "Assigned to the responsible attorney, due on the deadline."]);
                  redraw();
                }),
            }),
      );
    actions.push(
      iconButton("ellipsis", `More actions for ${it.title}`, {
        size: "sm",
        onclick: (e) =>
          menu(
            e.currentTarget,
            [
              it.status !== "open" ? { label: "Reopen", icon: "rotate-ccw", onSelect: () => statusDialog(ctx, it, "open", redraw) } : null,
              it.status !== "not_applicable" ? { label: "Not applicable…", icon: "circle", onSelect: () => statusDialog(ctx, it, "not_applicable", redraw) } : null,
              it.status !== "waived" && it.kind === "deadline" ? { label: "Waived…", icon: "flag", onSelect: () => statusDialog(ctx, it, "waived", redraw) } : null,
              it.dueOn && it.status === "open" && !it.calEventId
                ? {
                    label: "Add to calendar",
                    icon: "calendar",
                    onSelect: async () => {
                      await post(`/estate/households/${ctx.hid}/timeline/calendar`, { ids: [it.id] });
                      toast("Added to the calendar");
                      redraw();
                    },
                  }
                : null,
              it.url ? { label: `Read ${it.citation}`, icon: "external-link", onSelect: () => window.open(it.url, "_blank", "noopener") } : null,
            ],
            "Timeline item actions",
          ),
      }),
    );
  }
  const notes = [
    it.caveat ? h("li", icon("info", { size: 13 }), it.caveat) : null,
    it.assumption ? h("li", icon("hourglass", { size: 13 }), it.assumption) : null,
    it.courtDayNote ? h("li", icon("triangle-alert", { size: 13 }), it.courtDayNote) : null,
    it.note ? h("li.tl-usernote", icon("sticky-note", { size: 13 }), it.note, it.statusBy ? h("span.muted", ` (${it.statusBy})`) : null) : null,
  ].filter(Boolean);
  return h(
    "li.tl-item" + `.tl-${st.tone}` + (finished ? ".tl-finished" : "") + (it.projected ? ".tl-projected" : "") + (st.overdue ? ".tl-overdue" : "") + (it.kind === "note" ? ".tl-note" : ""),
    { dataset: { key: it.key, status: it.status } },
    h(
      "div.tl-date",
      { "aria-hidden": "true" },
      d ? [h("span.tl-day", String(d.getUTCDate())), h("span.tl-wd", WD[d.getUTCDay()])] : h("span.tl-wd", it.kind === "asap" ? "Now" : "—"),
    ),
    h("span.tl-dot", { "aria-hidden": "true" }, it.status === "done" ? icon("check", { size: 12 }) : st.overdue ? icon("triangle-alert", { size: 11 }) : null),
    h(
      "div.tl-body",
      h(
        "div.tl-head",
        h("h3.tl-title", it.title),
        h(
          "div.tl-pills",
          pill(st.text, st.tone),
          it.projected ? pill("Projected", "brand", { dot: false, title: "The step this depends on hasn't happened; this is the earliest it could be" }) : null,
          it.kind === "earliest" ? pill("Earliest date", "neutral", { dot: false }) : null,
          it.autoMarked ? pill("Marked by event", "neutral", { dot: false }) : null,
          it.calEventId ? pill("On calendar", "neutral", { dot: false }) : null,
        ),
      ),
      h("p.tl-window", windowText(it), it.rolledFrom ? h("span.muted", ` (moved from ${fmtDay(it.rolledFrom)})`) : null),
      it.what ? h("p.tl-what", it.what) : null,
      h(
        "p.tl-meta",
        h("span", icon("user", { size: 13 }), " ", it.responsible || it.who || "—"),
        h("span", icon("clock", { size: 13 }), " ", it.basis),
        it.citation ? (it.url ? h("a", { href: it.url, target: "_blank", rel: "noopener" }, icon("scale", { size: 13 }), " ", it.citation) : h("span", icon("scale", { size: 13 }), " ", it.citation)) : null,
      ),
      notes.length ? h("ul.tl-notes", notes) : null,
    ),
    actions.length ? h("div.tl-actions", actions) : null,
  );
}

/** The vertical timeline: an "as soon as possible" group, then months, with a today marker. */
export function timelineList(ctx, items, today, redraw) {
  const asap = items.filter((i) => i.kind === "asap" && i.status === "open");
  const checks = items.filter((i) => i.kind === "check" || (!i.dueOn && !i.earliestOn && i.kind !== "asap" && i.kind !== "note"));
  const dated = items.filter((i) => !asap.includes(i) && !checks.includes(i) && (i.dueOn || i.earliestOn));
  const groups = [];
  if (asap.length) groups.push(h("li.tl-group", h("h3.tl-month", "As soon as possible"), h("ol.tl-items", asap.map((i) => itemRow(ctx, i, today, redraw)))));
  if (checks.length) groups.push(h("li.tl-group", h("h3.tl-month", "Checks"), h("ol.tl-items", checks.map((i) => itemRow(ctx, i, today, redraw)))));
  const byMonth = new Map();
  for (const it of dated) {
    const k = (it.dueOn ?? it.earliestOn).slice(0, 7);
    (byMonth.get(k) ?? byMonth.set(k, []).get(k)).push(it);
  }
  const todayMarker = () => h("li.tl-today", { "aria-label": `Today, ${fmtDay(today)}` }, h("span.tl-today-label", `Today · ${fmtDay(today)}`));
  let placed = false;
  const keys = [...byMonth.keys()].sort();
  if (!keys.includes(today.slice(0, 7))) keys.push(today.slice(0, 7)), keys.sort();
  for (const k of keys) {
    const list = (byMonth.get(k) ?? []).sort((a, b) => (a.dueOn ?? a.earliestOn).localeCompare(b.dueOn ?? b.earliestOn));
    const rows = [];
    for (const it of list) {
      if (!placed && (it.dueOn ?? it.earliestOn) >= today) (rows.push(todayMarker()), (placed = true));
      rows.push(itemRow(ctx, it, today, redraw));
    }
    if (!placed && k === today.slice(0, 7) && !rows.length) {
      groups.push(h("li.tl-group.tl-today-only", h("ol.tl-items", todayMarker())));
      placed = true;
      continue;
    }
    if (!placed && k === today.slice(0, 7)) (rows.push(todayMarker()), (placed = true));
    if (!rows.length) continue;
    const [y, m] = k.split("-").map(Number);
    groups.push(h("li.tl-group" + (k === today.slice(0, 7) ? ".tl-current" : ""), h("h3.tl-month", `${MONTHS[m - 1]} ${y}`), h("ol.tl-items", rows)));
  }
  return h("ol.tl", { "aria-label": "Timeline" }, groups);
}

function closeSummary(a) {
  const c = a.close;
  if (!c || (!c.chosen && !c.options.length)) return null;
  if (c.chosen)
    return h(
      "div.tl-close",
      h("span.tl-close-label", "Earliest this estate can close"),
      h("strong.tl-close-date", c.chosen.earliestOn ? fmtDay(c.chosen.earliestOn) : "Not computed"),
      c.chosen.projected ? pill("Projected", "brand", { dot: false }) : null,
      !c.chosen.verified ? pill("Check with counsel", "warning", { dot: false }) : null,
      h("p.muted", c.chosen.basis, c.chosen.note ? " " + c.chosen.note : ""),
    );
  return h(
    "div.tl-close",
    h("span.tl-close-label", "Earliest close, by path (path not chosen yet)"),
    h(
      "table.tl-close-table",
      h(
        "tbody",
        c.options.map((o) => h("tr", h("th", { scope: "row" }, pathLabel(o.path)), h("td", o.earliestOn ? fmtDay(o.earliestOn) : "—", o.projected ? " (projected)" : "", !o.verified ? " ⚠" : ""), h("td.muted", o.basis))),
      ),
    ),
  );
}

/** "What if" panel: try a date for the next step(s) and see what moves. Nothing is saved. */
function whatIfPanel(ctx, admins, today) {
  if (!admins.length) return null;
  let admin = admins.find((a) => a.status === "open") ?? admins[0];
  const out = h("div.tl-whatif-out", { "aria-live": "polite" });
  const steps = h("div.tl-whatif-steps");
  const kindsFor = (a) =>
    a.kind === "death"
      ? ["petition_filed", "order_fixing_hearing", "first_publication", "last_publication", "hearing_held", "letters_issued", "spousal_notice_sent", "creditor_actual_notice", "inventory_filed", "trusteeship_accepted", "trust_contest_notice_sent", "extension_4768_filed", "estate_closed"]
      : ["petition_filed", "emergency_guardian_appointed", "guardian_appointed", "conservator_appointed", "plan_filed", "inventory_filed", "court_order_on_assets", "trusteeship_accepted"];
  const addStep = (kind = null, date = null) => {
    const kinds = kindsFor(admin);
    const k = select(kinds.map((x) => ({ value: x, label: stepLabel(x) })), kind ?? kinds[0], { "aria-label": "Step" });
    const d = h("input", { type: "date", value: date ?? today, "aria-label": "Date" });
    const lab = h("input", { type: "text", placeholder: "Creditor (optional)", "aria-label": "Who (optional)" });
    const row = h("div.tl-whatif-step", k, d, lab, iconButton("x", "Remove step", { size: "sm", onclick: () => row.remove() }));
    steps.append(row);
  };
  const run = async (btn) => {
    const evs = [...steps.querySelectorAll(".tl-whatif-step")].map((r) => ({ kind: r.querySelector("select").value, date: r.querySelector("input[type=date]").value, label: r.querySelector("input[type=text]").value || undefined }));
    if (!evs.length) return;
    await withLoading(btn, async () => {
      try {
        const r = await post(`/estate/households/${ctx.hid}/timeline/what-if`, { administrationId: admin.id, events: evs });
        const moved = r.changes.filter((c) => c.before && (c.after.dueOn ?? c.after.earliestOn));
        const added = r.changes.filter((c) => !c.before);
        replace(
          out,
          h("p.tl-whatif-note", icon("info", { size: 14 }), " Not saved. Record the step on the Administration tab when it actually happens."),
          r.close?.chosen ? h("p", h("strong", "Earliest close: "), r.close.chosen.earliestOn ? fmtDay(r.close.chosen.earliestOn) : "—", r.close.chosen.projected ? " (still projected)" : "") : null,
          moved.length || added.length
            ? h(
                "table.tl-whatif-table",
                h("thead", h("tr", h("th", "Item"), h("th", "Now"), h("th", "If so"))),
                h(
                  "tbody",
                  [...moved, ...added].map((c) =>
                    h(
                      "tr",
                      h("td", c.title, h("div.muted.small", c.citation)),
                      h("td", c.before ? (c.before.dueOn ?? c.before.earliestOn ? fmtDay(c.before.dueOn ?? c.before.earliestOn) + (c.before.projected ? " (projected)" : "") : "—") : h("span.muted", "Not on the timeline")),
                      h("td", h("strong", fmtDay(c.after.dueOn ?? c.after.earliestOn) || "As soon as possible"), c.after.projected ? h("span.muted", " (projected)") : null),
                    ),
                  ),
                ),
              )
            : h("p.muted", "No dates change."),
        );
      } catch (x) {
        replace(out, callout({ tone: "danger", body: x.message }));
      }
    });
  };
  addStep();
  const adminSel =
    admins.length > 1
      ? select(admins.map((a) => ({ value: a.id, label: `${a.subjectName}: ${a.kind === "death" ? "estate" : "incapacity"}` })), admin.id, {
          "aria-label": "Administration",
          onchange: (e) => ((admin = admins.find((a) => a.id === Number(e.target.value))), steps.replaceChildren(), addStep(), out.replaceChildren()),
        })
      : null;
  const runBtn = button("Show dates", { variant: "primary", size: "sm", icon: "arrow-right", onclick: (e) => run(e.currentTarget) });
  return card({
    title: "What if…",
    subtitle: "Try a date for the next step and see the projected dates. Nothing is saved.",
    icon: "sliders-horizontal",
    className: "tl-whatif",
    body: h("div", adminSel, steps, h("div.row-actions", button("Add a step", { size: "sm", variant: "ghost", icon: "plus", onclick: () => addStep() }), runBtn), out),
  });
}

const LIFE = ["marriage", "divorce", "birth_or_adoption", "moved_state", "asset_change"];

/** Life events for the living clients: each one adds a follow-up to the timeline. */
function lifeEventsCard(ctx, events, people, reload) {
  const life = events.filter((e) => LIFE.includes(e.kind));
  const clients = people.filter((p) => (p.role === "client" || p.role === "spouse") && !p.deceasedOn);
  if (!clients.length) return null;
  const add = () =>
    recordDialog({
      title: "Record a life event",
      defs: [
        { key: "kind", label: "What happened", type: "select", options: LIFE.map((k) => ({ value: k, label: stepLabel(k) })), required: true },
        { key: "personId", label: "Who", type: "select", options: people.map((p) => ({ value: p.id, label: fullName(p) })), blank: "The household" },
        { key: "onDate", label: "On", type: "date", required: true },
        { key: "notes", label: "Note", wide: true },
      ],
      record: { kind: "marriage", personId: clients[0].id, onDate: new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" }) },
      onSave: async (v) => {
        await post(`/estate/households/${ctx.hid}/events`, { kind: v.kind, onDate: v.onDate, personId: v.personId ? Number(v.personId) : null, details: v.notes ? { notes: v.notes } : {} });
        toast(["Life event recorded", "A follow-up has been added to the timeline."]);
        await reload();
      },
    });
  return card({
    title: "Life events",
    subtitle: "A marriage, divorce, new child, move or asset change adds a plan follow-up",
    icon: "users",
    actions: button("Record", { size: "sm", icon: "plus", onclick: add }),
    body: life.length
      ? h(
          "ul.tl-notelist",
          life.map((e) =>
            h(
              "li.tl-life",
              h("span", h("strong", stepLabel(e.kind)), ` · ${fmtDay(e.onDate)}`, e.personId ? h("span.muted", ` · ${people.find((p) => p.id === e.personId)?.firstName ?? ""}`) : null, e.details?.notes ? h("p", e.details.notes) : null),
              iconButton("trash-2", "Delete life event", {
                size: "sm",
                onclick: async () => {
                  if (!confirm("Delete this life event? Its follow-up will be marked as no longer applying.")) return;
                  await del(`/estate/households/${ctx.hid}/events/${e.id}`);
                  await reload();
                },
              }),
            ),
          ),
        )
      : h("p.muted", "None recorded. For a death or incapacity, use the Administration tab."),
  });
}

registerTab({
  id: "timeline",
  label: "Timeline",
  icon: "calendar-clock",
  order: 80,
  render: async (ctx) => {
    useStyles("estate-admin");
    const root = h("div.estate-stack.tl-page");
    const state = { status: "open", cat: "all", projected: true };
    let data = null;
    let events = [];
    const load = async () => {
      [data, events] = await Promise.all([get(`/estate/households/${ctx.hid}/timeline?all=1`), get(`/estate/households/${ctx.hid}/events`)]);
      draw();
    };
    const tctx = { hid: ctx.hid, get today() {
      return data.today;
    } };
    function draw() {
      const today = data.today;
      const live = data.items.filter((i) => !i.stale);
      const stale = data.items.filter((i) => i.stale);
      const shown = live.filter((i) => {
        if (!state.projected && i.projected) return false;
        if (state.cat !== "all" && i.category !== state.cat) return false;
        if (i.kind === "note") return false;
        if (state.status === "open") return i.status === "open";
        if (state.status === "done") return i.status !== "open";
        return true;
      });
      const notes = live.filter((i) => i.kind === "note");
      const open = live.filter((i) => i.status === "open" && i.kind !== "note" && !i.projected);
      const overdue = open.filter((i) => itemState(i, today).overdue);
      const next = open.filter((i) => i.dueOn && i.dueOn >= today && i.own !== false).sort((a, b) => a.dueOn.localeCompare(b.dueOn))[0];
      const calendarable = open.filter((i) => i.dueOn && !i.calEventId);
      const counts = (s) => live.filter((i) => i.kind !== "note" && (s === "open" ? i.status === "open" : s === "done" ? i.status !== "open" : true) && (state.projected || !i.projected)).length;
      const heads = data.administrations.map((a) =>
        card({
          className: "tl-admin",
          title: `${a.subjectName}: ${a.kind === "death" ? `died ${fmtDay(a.date)}` : `incapacity from ${fmtDay(a.date)}`}`,
          subtitle: [pathLabel(a.path, a.kind), a.fiduciaryName ? `${a.kind === "death" ? "Personal representative" : "Agent"}: ${a.fiduciaryName}` : null, a.courtCounty ? `${a.courtCounty} County` : null, a.caseNumber].filter(Boolean).join(" · "),
          icon: a.kind === "death" ? "landmark" : "shield-check",
          actions: [a.status === "closed" ? pill(`Closed ${fmtDay(a.closedOn)}`, "neutral") : null, button("Administration", { size: "sm", variant: "ghost", href: `#/estate/${ctx.hid}/administration`, iconRight: "arrow-right" })],
          body: h(
            "div.tl-admin-body",
            a.path === "undecided" && a.suggestion && a.kind === "death"
              ? callout({ tone: "info", title: `Suggested path: ${pathLabel(a.suggestion.suggested)}`, body: a.suggestion.reasons[0], action: button("Choose a path", { size: "sm", href: `#/estate/${ctx.hid}/administration` }) })
              : null,
            closeSummary(a),
          ),
        }),
      );
      const toolbar = h(
        "div.tl-toolbar",
        segmented(
          [
            { value: "open", label: "Open", count: counts("open") },
            { value: "done", label: "Finished", count: counts("done") },
            { value: "all", label: "All", count: counts("all") },
          ],
          state.status,
          (v) => ((state.status = v), draw()),
          { label: "Show" },
        ),
        select([{ value: "all", label: "Every kind" }, ...Object.entries(CATS).map(([value, label]) => ({ value, label }))], state.cat, { "aria-label": "Kind of item", onchange: (e) => ((state.cat = e.target.value), draw()) }),
        h("label.estate-check", h("input", { type: "checkbox", checked: state.projected, onchange: (e) => ((state.projected = e.target.checked), draw()) }), h("span", "Show projected")),
        h("span.spacer"),
        button(`Add ${calendarable.length} open deadline${calendarable.length === 1 ? "" : "s"} to calendar`, {
          size: "sm",
          icon: "calendar",
          disabled: !calendarable.length,
          onclick: (e) =>
            withLoading(e.currentTarget, async () => {
              const r = await post(`/estate/households/${ctx.hid}/timeline/calendar`, {});
              toast([`${plural(r.added, "deadline")} added to the calendar`, "They move with the timeline if a date changes."]);
              await load();
            }),
        }),
      );
      replace(
        root,
        callout({ tone: "warning", title: "Check every date", body: data.disclaimer }),
        h(
          "div.stats-row",
          h("div.stat.stat-v2" + (overdue.length ? ".late" : ""), h("span.stat-top", h("span.stat-label", "Overdue")), h("span.stat-n", String(overdue.length))),
          h("div.stat.stat-v2", h("span.stat-top", h("span.stat-label", "Open")), h("span.stat-n", String(open.length))),
          h("div.stat.stat-v2", h("span.stat-top", h("span.stat-label", "Next deadline")), h("span.stat-n.tl-stat-date", next ? fmtDay(next.dueOn) : "—"), next ? h("span.stat-hint", next.title) : null),
          h("div.stat.stat-v2", h("span.stat-top", h("span.stat-label", "Finished")), h("span.stat-n", String(live.filter((i) => i.status !== "open").length))),
        ),
        heads,
        h(
          "div.tl-layout",
          h(
            "div.tl-main",
            toolbar,
            shown.length
              ? timelineList(tctx, shown, today, load)
              : emptyState({ icon: "calendar-clock", title: state.status === "open" ? "Nothing open" : "Nothing here", body: data.administrations.length ? "Change the filters to see more." : "No administration yet. Record a death or incapacity on the Administration tab and the timeline starts itself.", compact: true }),
            stale.length
              ? h("details.tl-stale", h("summary", `${plural(stale.length, "item")} no longer apply`), h("p.muted", "Kept for the record after a change to the file (an event deleted, the path changed). Status and notes are kept."), timelineList(tctx, stale, today, load))
              : null,
          ),
          h(
            "aside.tl-side",
            whatIfPanel(tctx, data.administrations.filter((a) => a.status === "open"), today),
            lifeEventsCard(tctx, events, ctx.bundle.people, load),
            notes.length
              ? card({
                  title: "Check with counsel",
                  subtitle: "Not verified, so not used for any date",
                  icon: "triangle-alert",
                  className: "tl-notes-card",
                  body: h("ul.tl-notelist", notes.map((n) => h("li", h("strong", n.title), h("p", n.what), h("span.muted.small", n.url ? h("a", { href: n.url, target: "_blank", rel: "noopener" }, n.citation) : n.citation)))),
                })
              : null,
          ),
        ),
      );
    }
    await load();
    return root;
  },
});
