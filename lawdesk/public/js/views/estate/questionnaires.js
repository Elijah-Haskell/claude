// The firm's questionnaires: the list (with plan reviews coming due) and the builder.
// Routes: #/estate/questionnaires, #/estate/questionnaires/new (copies the built-in one),
// #/estate/questionnaires/:id. The built-in Kansas questionnaire can't be changed; firms copy it.

import { h, modal, select, toast, replace } from "../../dom.js";
import { get, post, patch, del } from "../../api.js";
import { pageHeader, button, iconButton, card, pill, callout, field, useStyles, emptyState, loadingBlock } from "../../ui/components.js";
import { estateStyles, fmtDay, label } from "./shared.js";

const TYPE_LABELS = {
  text: "Short answer",
  longtext: "Long answer",
  date: "Date",
  yesno: "Yes / no",
  choice: "Pick one",
  multi: "Pick any",
  money: "Dollar amount",
  number: "Number",
  email: "Email",
  phone: "Phone",
  ssn: "Social Security number",
  address: "Address",
  group: "List",
  upload: "File upload",
  info: "Text only (no answer)",
};
const NEW_TYPES = ["text", "longtext", "date", "yesno", "choice", "multi", "money", "number", "email", "phone", "info"];
const ENTITY_LABELS = { people: "people in the plan", fiduciaries: "fiduciary appointments", gifts: "gifts", assets: "assets", debts: "debts", digital: "online accounts", vault: "the vault" };

function styles() {
  estateStyles();
  useStyles("estate-questionnaire");
}

// ------------------------------------------------------------------ list

export async function questionnairesView() {
  styles();
  const [list, due] = await Promise.all([get("/estate/questionnaires"), get("/estate/reviews-due?days=60")]);
  const copy = async (from) => {
    const q = await post("/estate/questionnaires", { copyOf: from.builtIn ? "builtin" : from.id });
    toast("Copy made");
    location.hash = `#/estate/questionnaires/${q.id}`;
  };
  const rows = h(
    "ul.qs-due",
    list.map((q) =>
      h(
        "li",
        q.builtIn ? h("span.qs-sec-title", h("strong", q.name)) : h("a", { href: `#/estate/questionnaires/${q.id}` }, h("strong", q.name)),
        q.isDefault ? pill("Firm default", "brand") : null,
        h("span.muted", `${q.sectionCount} sections · ${q.questionCount} questions`),
        q.builtIn ? button("Copy to edit", { size: "sm", icon: "copy", onclick: () => copy(q) }) : h("span.qs-actions", button("Edit", { size: "sm", icon: "pencil", href: `#/estate/questionnaires/${q.id}` }), button("Copy", { size: "sm", variant: "ghost", onclick: () => copy(q) })),
      ),
    ),
  );
  const dueList = due.length
    ? h(
        "ul.qs-due",
        due.map((d) => h("li", h("a", { href: `#/estate/${d.id}/questionnaire` }, d.name), d.overdue ? pill("Overdue", "danger") : null, h("span.muted", `${fmtDay(d.nextReviewOn)} · ${label(d.reviewFrequency)}`))),
      )
    : emptyState({ icon: "calendar-clock", title: "No plan reviews due in the next 60 days", compact: true });
  return h(
    "div.page.estate-page",
    pageHeader({
      title: "Questionnaires",
      subtitle: "What clients are asked in their estate-planning questionnaire. Copy the built-in Kansas questionnaire to change the wording, add or remove questions, or reorder sections.",
      breadcrumbs: [{ label: "Estate planning", href: "#/estate" }, { label: "Questionnaires" }],
      actions: [button("New questionnaire", { variant: "primary", icon: "plus", href: "#/estate/questionnaires/new" })],
    }),
    h("div.estate-stack", card({ title: "Questionnaires", icon: "list-checks", flush: true, body: rows }), card({ title: "Plan reviews coming due", subtitle: "Clients who asked to be reminded to keep their plan current.", icon: "calendar-clock", flush: true, body: dueList })),
  );
}

// ------------------------------------------------------------------ builder

const clone = (x) => JSON.parse(JSON.stringify(x));
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "q";

function condText(c, byKey, facts) {
  if (!c) return null;
  if (c.fact) return facts[c.fact] || c.fact;
  if (c.key) {
    const q = byKey.get(c.key);
    const what = q ? `"${q.label.slice(0, 40)}${q.label.length > 40 ? "…" : ""}"` : c.key;
    if (c.isTrue !== undefined) return `${what} is ${c.isTrue ? "yes" : "no"}`;
    if (c.equals !== undefined) return `${what} is ${q?.options?.find((o) => o.value === c.equals)?.label ?? c.equals}`;
    if (c.oneOf) return `${what} is ${c.oneOf.map((v) => q?.options?.find((o) => o.value === v)?.label ?? v).join(" or ")}`;
    return `${what} is answered`;
  }
  return "a combined condition";
}

/** A small editor for one condition: always / a fact about the family / an answer to a question. */
function condEditor(initial, allQuestions, facts, selfKey) {
  const askable = allQuestions.filter((q) => (q.type === "yesno" || q.type === "choice" || q.type === "multi") && q.key !== selfKey);
  const complex = initial && !initial.fact && !(initial.key && (initial.isTrue !== undefined || initial.equals !== undefined));
  const mode = select(
    [{ value: "always", label: "Always" }, { value: "fact", label: "When this is true about the clients…" }, { value: "answer", label: "When an answer is…" }, ...(complex ? [{ value: "keep", label: "Keep the current condition" }] : [])],
    complex ? "keep" : initial?.fact ? "fact" : initial?.key ? "answer" : "always",
    { "aria-label": "Show this" },
  );
  const fact = select(Object.entries(facts).map(([value, l]) => ({ value, label: l })), initial?.fact ?? "married", { "aria-label": "Fact" });
  const qSel = select(askable.map((q) => ({ value: q.key, label: q.label.slice(0, 80) })), initial?.key ?? askable[0]?.key, { "aria-label": "Question" });
  const valWrap = h("span");
  let valSel;
  const drawVal = () => {
    const q = askable.find((x) => x.key === qSel.value);
    const opts = !q ? [] : q.type === "yesno" ? [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] : q.options;
    const cur = initial?.key === qSel.value ? (initial.isTrue !== undefined ? String(initial.isTrue) : initial.equals) : undefined;
    valSel = select(opts, cur ?? opts[0]?.value, { "aria-label": "Answer" });
    replace(valWrap, valSel);
  };
  qSel.addEventListener("change", drawVal);
  drawVal();
  const extra = h("div.qb-cond", { hidden: true });
  const sync = () => {
    extra.hidden = mode.value === "always" || mode.value === "keep";
    replace(extra, mode.value === "fact" ? fact : mode.value === "answer" ? [qSel, valWrap] : null);
  };
  mode.addEventListener("change", sync);
  sync();
  const node = h("div.qs-stack", mode, extra);
  node.read = () => {
    if (mode.value === "always") return undefined;
    if (mode.value === "keep") return initial;
    if (mode.value === "fact") return { fact: fact.value };
    const q = askable.find((x) => x.key === qSel.value);
    if (!q) return undefined;
    return q.type === "yesno" ? { key: q.key, isTrue: valSel.value === "true" } : { key: q.key, equals: valSel.value };
  };
  return node;
}

function questionDialog({ q, section, all, facts, onSave }) {
  const isNew = !q;
  q = q ? clone(q) : { key: "", label: "", type: "text" };
  const locked = q.type === "group" || q.type === "upload" || q.type === "ssn" || q.type === "address" || !!q.field || !!q.householdField;
  const err = h("p.error-text", { role: "alert" });
  const lab = h("textarea", { rows: 2, value: q.label, required: true });
  const help = h("textarea", { rows: 2, value: q.help ?? "" });
  const type = locked ? h("input", { value: TYPE_LABELS[q.type], disabled: true }) : select(NEW_TYPES.map((t) => ({ value: t, label: TYPE_LABELS[t] })), q.type);
  const opts = h("textarea", { rows: 5, value: (q.options || []).map((o) => o.label).join("\n") });
  const optsField = field("Choices", opts, { hint: "One per line" });
  const req = h("input", { type: "checkbox", checked: !!q.required });
  const per = h("input", { type: "checkbox", checked: !!q.perClient, disabled: locked });
  const cond = condEditor(q.showIf, all, facts, q.key);
  const syncType = () => (optsField.hidden = !["choice", "multi"].includes(locked ? q.type : type.value));
  if (!locked) type.addEventListener("change", syncType);
  syncType();
  const form = h(
    "form.modal-body.estate-form.qb-form",
    locked ? callout({ tone: "info", body: q.type === "group" ? `This question adds rows to ${ENTITY_LABELS[q.entity] || "the client file"}; its kind can't change, but you can reword it, require it or set when it shows.` : "This question saves to the client's record, so its kind can't change." }) : null,
    field("Question", lab, { required: true }),
    field("Help text", help, { optional: true }),
    field("Kind of answer", type),
    optsField,
    h("label.estate-check", req, h("span", "Needed (shown as missing until answered)")),
    h("label.estate-check", per, h("span", "Ask each client separately (side by side for couples)")),
    field("Show this question", cond),
    err,
    h("div.form-actions", h("span.spacer"), button("Cancel", { onclick: () => dlg.close() }), button(isNew ? "Add question" : "Save", { variant: "primary", type: "submit" })),
  );
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = lab.value.trim();
    if (!text) return (err.textContent = "Write the question.");
    q.label = text;
    if (help.value.trim()) q.help = help.value.trim();
    else delete q.help;
    if (!locked) q.type = type.value;
    if (["choice", "multi"].includes(q.type)) {
      const lines = opts.value.split("\n").map((s) => s.trim()).filter(Boolean);
      if (!lines.length) return (err.textContent = "Add at least one choice.");
      const old = q.options || [];
      q.options = lines.map((l) => old.find((o) => o.label === l) ?? { value: slugify(l), label: l });
    } else if (!locked) delete q.options;
    q.required = req.checked || undefined;
    if (!locked) q.perClient = per.checked || undefined;
    const c = cond.read();
    if (c) q.showIf = c;
    else delete q.showIf;
    if (isNew) {
      let key = `${section.id}.${slugify(text)}`;
      const used = new Set(all.map((x) => x.key));
      for (let i = 2; used.has(key); i++) key = `${section.id}.${slugify(text)}_${i}`;
      q.key = key;
    }
    onSave(JSON.parse(JSON.stringify(q)));
    dlg.close();
  });
  const dlg = modal(isNew ? "Add a question" : "Edit question", form, { wide: true });
  lab.focus();
}

export async function questionnaireEditView([idStr]) {
  styles();
  if (idStr === "new") {
    const q = await post("/estate/questionnaires", { copyOf: "builtin" });
    location.replace(`#/estate/questionnaires/${q.id}`);
    return h("div.page", loadingBlock());
  }
  const [q, meta] = await Promise.all([get(`/estate/questionnaires/${Number(idStr)}`), get("/estate/questionnaires/meta")]);
  let sections = clone(q.sections);
  let dirty = false;
  const name = h("input", { value: q.name, "aria-label": "Questionnaire name" });
  const isDefault = h("input", { type: "checkbox", checked: q.isDefault });
  const dirtyNote = h("span.qb-dirty");
  const markDirty = () => {
    dirty = true;
    dirtyNote.textContent = "Unsaved changes";
  };
  name.addEventListener("input", markDirty);
  isDefault.addEventListener("change", markDirty);
  const list = h("div.qb-sections");
  const allQs = () => sections.flatMap((s) => s.questions);
  const move = (arr, i, d) => {
    const j = i + d;
    if (j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    markDirty();
    draw();
  };
  function draw() {
    const byKey = new Map(allQs().map((x) => [x.key, x]));
    replace(
      list,
      sections.map((s, si) => {
        const title = h("input", { value: s.title, "aria-label": "Section title", oninput: (e) => ((s.title = e.target.value), markDirty()) });
        const intro = h("textarea.qb-intro", { rows: 2, value: s.intro ?? "", placeholder: "Introduction shown at the top of the section (optional)", oninput: (e) => ((s.intro = e.target.value || undefined), markDirty()) });
        const sc = condText(s.showIf, byKey, meta.facts);
        const tools = h(
          "span.qb-q-tools",
          iconButton("arrow-up", "Move section up", { size: "sm", onclick: () => move(sections, si, -1) }),
          iconButton("arrow-down", "Move section down", { size: "sm", onclick: () => move(sections, si, 1) }),
          iconButton("sliders-horizontal", "When this section shows", {
            size: "sm",
            onclick: () => {
              const ce = condEditor(s.showIf, allQs(), meta.facts, null);
              const f = h("form.modal-body.estate-form.qb-form", field("Show this section", ce), h("div.form-actions", h("span.spacer"), button("Cancel", { onclick: () => d.close() }), button("Save", { variant: "primary", type: "submit" })));
              f.addEventListener("submit", (e) => {
                e.preventDefault();
                const c = ce.read();
                if (c) s.showIf = c;
                else delete s.showIf;
                markDirty();
                d.close();
                draw();
              });
              const d = modal(`When "${s.title}" shows`, f);
            },
          }),
          iconButton("trash-2", "Remove section", {
            size: "sm",
            onclick: () => {
              if (s.questions.some((x) => x.core)) return toast("This section has the clients' names, which every questionnaire needs.", { error: true });
              if (!confirm(`Remove the section "${s.title}" and its ${s.questions.length} questions?`)) return;
              sections.splice(si, 1);
              markDirty();
              draw();
            },
          }),
        );
        const qs = h(
          "ul.qb-questions",
          s.questions.map((x, qi) =>
            h(
              "li.qb-q",
              h(
                "div.qb-q-main",
                h("span.qb-q-label", x.label),
                h(
                  "span.qb-q-meta",
                  pill(TYPE_LABELS[x.type] || x.type, x.type === "group" ? "info" : "neutral", { dot: false }),
                  x.perClient ? pill("Each client", "brand", { dot: false }) : null,
                  x.required ? pill("Needed", "warning", { dot: false }) : null,
                  x.showIf ? h("span", `Shows if ${condText(x.showIf, byKey, meta.facts)}`) : null,
                ),
              ),
              h(
                "span.qb-q-tools",
                iconButton("arrow-up", "Move up", { size: "sm", onclick: () => move(s.questions, qi, -1) }),
                iconButton("arrow-down", "Move down", { size: "sm", onclick: () => move(s.questions, qi, 1) }),
                iconButton("pencil", "Edit question", { size: "sm", onclick: () => questionDialog({ q: x, section: s, all: allQs(), facts: meta.facts, onSave: (nq) => ((s.questions[qi] = nq), markDirty(), draw()) }) }),
                x.core
                  ? iconButton("lock", "The clients' names can't be removed", { size: "sm", disabled: true })
                  : iconButton("trash-2", "Remove question", {
                      size: "sm",
                      onclick: () => {
                        const usedBy = allQs().filter((o) => JSON.stringify(o.showIf ?? null).includes(`"${x.key}"`)).concat(sections.filter((o) => JSON.stringify(o.showIf ?? null).includes(`"${x.key}"`)));
                        if (usedBy.length) return toast(`Other questions show depending on this one ("${(usedBy[0].label || usedBy[0].title).slice(0, 50)}"). Change those first.`, { error: true });
                        s.questions.splice(qi, 1);
                        markDirty();
                        draw();
                      },
                    }),
              ),
            ),
          ),
        );
        return card({
          title: `${si + 1}. ${s.title || "Untitled section"}`,
          subtitle: sc ? `Shows if ${sc}` : null,
          actions: tools,
          flush: true,
          body: h("div", h("div.qs-stack.qb-foot", h("div.qb-section-head", title), intro), qs, h("div.qb-foot", button("Add question", { size: "sm", icon: "plus", onclick: () => questionDialog({ q: null, section: s, all: allQs(), facts: meta.facts, onSave: (nq) => (s.questions.push(nq), markDirty(), draw()) }) }))),
        });
      }),
      h(
        "div",
        button("Add section", {
          icon: "plus",
          onclick: () => {
            let id = "section";
            for (let i = sections.length + 1; sections.some((x) => x.id === id); i++) id = `section${i}`;
            sections.push({ id, title: "New section", questions: [] });
            markDirty();
            draw();
          },
        }),
      ),
    );
  }
  const save = async () => {
    try {
      const r = await patch(`/estate/questionnaires/${q.id}`, { name: name.value, sections, isDefault: isDefault.checked });
      sections = clone(r.sections);
      dirty = false;
      dirtyNote.textContent = "";
      toast("Questionnaire saved");
      draw();
    } catch (x) {
      toast(x.message, { error: true });
    }
  };
  const remove = async () => {
    if (!confirm(`Delete "${q.name}"? Client files using it switch to the firm default. Answers are kept.`)) return;
    await del(`/estate/questionnaires/${q.id}`);
    toast("Questionnaire deleted");
    location.hash = "#/estate/questionnaires";
  };
  window.addEventListener("beforeunload", (e) => {
    if (dirty && document.body.contains(list)) e.preventDefault();
  });
  draw();
  return h(
    "div.page.estate-page",
    pageHeader({
      title: q.name,
      breadcrumbs: [{ label: "Estate planning", href: "#/estate" }, { label: "Questionnaires", href: "#/estate/questionnaires" }, { label: q.name }],
      actions: [button("Delete", { variant: "ghost", icon: "trash-2", onclick: remove })],
    }),
    h("div.estate-stack", card({ body: h("div.estate-grid", field("Name", name), h("label.estate-check", isDefault, h("span", "Use for new client files (firm default)"))) }), list),
    h("div.qb-bar", dirtyNote, button("Save questionnaire", { variant: "primary", icon: "check", onclick: save })),
  );
}
