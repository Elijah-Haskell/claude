// The questionnaire form, shared by the client portal (portal.js) and the staff "Questionnaire"
// tab. It draws one section from the view the server sends (GET .../questionnaire or
// /estate/portal), saves each answer as soon as it changes, and redraws the section when the
// answer changes which questions show. All text goes in through h(), never innerHTML.
//
//   sectionForm(view, sectionId, adapter, { onView })
//   adapter: { saveAnswers(values), addItem(key, clientId, item), updateItem(key, id, item),
//              removeItem(key, id), upload?(file, fields) } — each returns a promise of the new view
//              (or nothing, in which case adapter.reload() is called).

import { h, select, modal, replace } from "../dom.js";
import { icon } from "../ui/icons.js";

// ------------------------------------------------------------------ formatting

export const fmtMoney = (c) => (c == null || c === "" ? "" : "$" + (Number(c) / 100).toLocaleString("en-US", { minimumFractionDigits: Number(c) % 100 ? 2 : 0, maximumFractionDigits: 2 }));
export const fmtDate = (iso) => (iso ? new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) : "");
export const fmtAddress = (a) => (a ? [a.line1, a.line2, [a.city, [a.state, a.zip].filter(Boolean).join(" ")].filter(Boolean).join(", "), a.county ? `${a.county} County` : null].filter(Boolean).join(", ") : "");
const optLabel = (opts, v) => (opts || []).find((o) => String(o.value) === String(v))?.label ?? String(v);

export function personName(view, id) {
  return view.people.find((p) => p.id === id)?.name || "";
}
function relatedToOptions(view) {
  const [a, b] = view.clients;
  if (!b) return [{ value: "client1", label: a?.firstName || "Mine" }];
  return [
    { value: "both", label: "Both of us" },
    { value: "client1", label: `${a.firstName}'s` },
    { value: "client2", label: `${b.firstName}'s` },
  ];
}

/** An answer in words, for review pages and the staff tab. */
export function answerText(q, v, view) {
  if (v == null || v === "") return "";
  switch (q.type) {
    case "yesno":
      return v === true ? "Yes" : v === false ? "No" : "";
    case "choice":
      return optLabel(q.options, v);
    case "multi":
      return (Array.isArray(v) ? v : []).map((x) => optLabel(q.options, x)).join(", ");
    case "money":
      return fmtMoney(v);
    case "date":
      return fmtDate(v);
    case "address":
      return fmtAddress(v);
    default:
      return String(v);
  }
}

/** One list item in words: "Sarah Hayes-Ortiz, born March 2, 1990" or "Checking, Demo Bank, $12,500". */
export function itemText(q, item, view) {
  const parts = [];
  for (const f of q.fields || []) {
    const v = item[f.key];
    if (v == null || v === "" || v === false) continue;
    if (f.key === "firstName" || f.key === "middleName") continue;
    if (f.key === "lastName") continue;
    if (f.type === "person" || f.type === "client") parts.push(personName(view, v));
    else if (f.type === "relatedTo") view.clients.length > 1 && parts.push(v === "both" ? "child of both" : v === "client1" ? `${view.clients[0].firstName}'s child` : v === "client2" ? `${view.clients[1].firstName}'s child` : "");
    else if (f.type === "money") parts.push(fmtMoney(v));
    else if (f.type === "date") parts.push((f.key === "deceasedOn" ? "died " : f.key === "dob" ? "born " : "") + fmtDate(v));
    else if (f.type === "yesno") parts.push(f.key === "specialNeeds" ? "special needs" : f.key === "joint" ? "joint" : f.label.replace(/\?$/, ""));
    else if (f.type === "choice") parts.push(f.key === "rank" ? (Number(v) === 1 ? "first choice" : Number(v) === 2 ? "first backup" : "second backup") : optLabel(f.options, v));
    else if (f.type === "address") parts.push(fmtAddress(v));
    else parts.push(String(v));
  }
  const name = q.entity === "people" ? item.name : null;
  return [name, ...parts].filter(Boolean).join(" · ");
}

// ------------------------------------------------------------------ helpers over the view

export const sectionState = (view, id) => view.state.sections.find((s) => s.id === id);
export const questionState = (view, sid, key) => sectionState(view, sid)?.questions.find((q) => q.key === key);
export const visibleSections = (view) => view.questionnaire.sections.filter((s) => sectionState(view, s.id)?.visible);
const valueKey = (key, pid) => (pid == null ? key : `${key}@${pid}`);
const domId = (key, pid, sub = "") => `q-${key.replace(/[^a-z0-9]/gi, "-")}-${pid ?? "h"}${sub ? "-" + sub : ""}`;
const clientName = (view, pid) => view.clients.find((c) => c.id === pid)?.firstName || "";

/** What decides the layout of a section: which questions show, for whom. */
function signature(view, sid) {
  return JSON.stringify(sectionState(view, sid)?.questions.map((q) => [q.key, q.visibleFor]) ?? []);
}

// ------------------------------------------------------------------ controls

function textControl(q, value, id, onSave) {
  const type = q.type === "email" ? "email" : q.type === "phone" ? "tel" : q.type === "date" ? "date" : "text";
  if (q.type === "longtext") {
    const t = h("textarea", { id, rows: 3, value: value ?? "" });
    t.addEventListener("change", () => onSave(t.value));
    return t;
  }
  if (q.type === "money") {
    const el = h("input", { id, inputmode: "decimal", placeholder: "0", value: value == null ? "" : (Number(value) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 }) });
    el.addEventListener("change", () => onSave(el.value.trim() === "" ? null : el.value));
    return h("span.q-money", h("span.q-money-unit", { "aria-hidden": "true" }, "$"), el);
  }
  const el = h("input", {
    id,
    type: q.type === "number" ? "text" : type,
    inputmode: q.type === "number" ? "decimal" : q.type === "phone" ? "tel" : null,
    autocomplete: q.type === "email" ? "email" : q.type === "phone" ? "tel" : "off",
    value: value ?? "",
  });
  el.addEventListener("change", () => onSave(el.value));
  return el;
}

function yesNo(value, id, onSave, labelledBy) {
  const name = id;
  const opt = (v, text) =>
    h(
      "label.q-pill",
      h("input", { type: "radio", name, value: String(v), checked: value === v, onchange: () => onSave(v) }),
      h("span", text),
    );
  return h("div.q-pills", { role: "radiogroup", id, "aria-labelledby": labelledBy }, opt(true, "Yes"), opt(false, "No"));
}

function choice(q, value, id, onSave, labelledBy) {
  if (q.options.length > 6) {
    const s = select([{ value: "", label: "Choose…" }, ...q.options], value ?? "", { id });
    s.addEventListener("change", () => onSave(s.value || null));
    return s;
  }
  return h(
    "div.q-options",
    { role: "radiogroup", id, "aria-labelledby": labelledBy },
    q.options.map((o) => h("label.q-option", h("input", { type: "radio", name: id, value: o.value, checked: String(value) === o.value, onchange: () => onSave(o.value) }), h("span", o.label))),
  );
}

function multi(q, value, id, onSave, labelledBy) {
  const box = h("div.q-options.q-multi", { id, role: "group", "aria-labelledby": labelledBy });
  const vals = new Set(Array.isArray(value) ? value : []);
  for (const o of q.options)
    box.append(
      h(
        "label.q-option",
        h("input", {
          type: "checkbox",
          value: o.value,
          checked: vals.has(o.value),
          onchange: (e) => {
            e.target.checked ? vals.add(o.value) : vals.delete(o.value);
            onSave([...vals]);
          },
        }),
        h("span", o.label),
      ),
    );
  return box;
}

function addressControl(value, id, onSave) {
  const a = { ...(value || {}) };
  const f = (k, label, attrs = {}) => {
    const el = h("input", { id: `${id}-${k}`, value: a[k] ?? "", autocomplete: attrs.autocomplete || "off", ...attrs });
    el.addEventListener("change", () => {
      a[k] = el.value.trim();
      onSave({ ...a });
    });
    return h("label.q-sub" + (attrs.wide ? ".wide" : ""), h("span", label), el);
  };
  return h(
    "div.q-address",
    { id },
    f("line1", "Street", { autocomplete: "address-line1", wide: true }),
    f("line2", "Apartment, suite (optional)", { autocomplete: "address-line2", wide: true }),
    f("city", "City", { autocomplete: "address-level2" }),
    f("state", "State", { autocomplete: "address-level1", maxlength: 20 }),
    f("zip", "ZIP", { autocomplete: "postal-code", inputmode: "numeric", maxlength: 10 }),
    f("county", "County"),
  );
}

function ssnControl(value, id, onSave) {
  const el = h("input", { id, inputmode: "numeric", autocomplete: "off", maxlength: 11, placeholder: value ? `On file: ${value}` : "###-##-####", value: "" });
  el.addEventListener("change", () => {
    if (!el.value.trim()) return;
    onSave(el.value.trim()).then(() => (el.value = ""));
  });
  return h("div.q-ssn", el, value ? h("span.q-ssn-note", icon("lock", { size: 13 }), `Stored securely. Only the last four digits (${value.slice(-4)}) are shown. Type a new number to replace it.`) : null);
}

// ------------------------------------------------------------------ lists (repeating groups)

function fieldControl(f, value, view, id) {
  switch (f.type) {
    case "longtext":
      return h("textarea", { id, rows: 2, value: value ?? "" });
    case "date":
      return h("input", { id, type: "date", value: value ?? "" });
    case "money":
      return h("span.q-money", h("span.q-money-unit", { "aria-hidden": "true" }, "$"), h("input", { id, inputmode: "decimal", value: value == null ? "" : (Number(value) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 }) }));
    case "yesno":
      return select([{ value: "", label: "Choose…" }, { value: "true", label: "Yes" }, { value: "false", label: "No" }], value == null ? "" : String(!!value), { id });
    case "choice":
      return select([{ value: "", label: "Choose…" }, ...f.options], value == null ? "" : String(value), { id });
    case "relatedTo":
      return select(relatedToOptions(view), value ?? (view.clients.length > 1 ? "both" : "client1"), { id });
    case "client":
      return select([{ value: "", label: view.clients.length > 1 ? "Choose…" : "—" }, ...view.clients.map((c) => ({ value: c.id, label: c.firstName }))], value ?? (view.clients.length === 1 ? view.clients[0].id : ""), { id });
    case "person": {
      const s = select(
        [{ value: "", label: "Choose…" }, ...view.people.map((p) => ({ value: p.id, label: p.name + (p.relationship ? ` (${p.relationship})` : ""), group: p.isClient ? "You" : "People in your plan" })), { value: "new", label: "Someone not listed yet…", group: "Add" }],
        value ?? "",
        { id },
      );
      const extra = h(
        "div.q-newperson",
        { hidden: true },
        h("label.q-sub", h("span", "First name"), h("input", { name: "np-first", autocomplete: "off" })),
        h("label.q-sub", h("span", "Last name"), h("input", { name: "np-last", autocomplete: "off" })),
        h("label.q-sub.wide", h("span", "Relationship to you, or charity name"), h("input", { name: "np-rel", autocomplete: "off" })),
      );
      s.addEventListener("change", () => (extra.hidden = s.value !== "new"));
      return h("div.q-person", s, extra);
    }
    case "address":
      return h(
        "div.q-address",
        { id },
        ["line1", "city", "state", "zip"].map((k) => h("label.q-sub" + (k === "line1" ? ".wide" : ""), h("span", { line1: "Street", city: "City", state: "State", zip: "ZIP" }[k]), h("input", { name: `addr-${k}`, value: value?.[k] ?? "", autocomplete: "off" }))),
      );
    default:
      return h("input", { id, type: f.type === "email" ? "email" : f.type === "phone" ? "tel" : "text", value: value ?? "", autocomplete: "off" });
  }
}

function readField(f, el) {
  switch (f.type) {
    case "yesno":
      return el.value === "" ? null : el.value === "true";
    case "money":
      return el.querySelector("input").value.trim() || null;
    case "client":
      return el.value ? Number(el.value) : null;
    case "person": {
      const s = el.querySelector("select");
      if (s.value === "new") {
        const first = el.querySelector('[name="np-first"]').value.trim();
        const last = el.querySelector('[name="np-last"]').value.trim();
        const rel = el.querySelector('[name="np-rel"]').value.trim();
        if (!first && !last) return rel ? { newPerson: { organization: rel } } : null;
        return { newPerson: { firstName: first, lastName: last, relationship: rel } };
      }
      return s.value ? Number(s.value) : null;
    }
    case "address": {
      const a = {};
      for (const i of el.querySelectorAll("input")) if (i.value.trim()) a[i.name.slice(5)] = i.value.trim();
      return a;
    }
    default:
      return el.value === "" ? null : el.value;
  }
}

/** The add/edit dialog for one list item. */
export function itemDialog(view, q, { item = null, title, onSave, onDelete }) {
  const err = h("p.error-text", { role: "alert" });
  const fields = (q.fields || []).filter((f) => !(f.type === "relatedTo" && view.clients.length < 2));
  const controls = fields.map((f) => {
    const id = `item-${f.key}`;
    const c = fieldControl(f, item ? item[f.key] : f.key === "rank" ? "1" : null, view, id);
    return [f, c];
  });
  const form = h(
    "form.modal-body.q-item-form",
    h(
      "div.q-item-grid",
      controls.map(([f, c]) =>
        h(
          (f.type === "longtext" || f.type === "address" || f.type === "person" || f.label.length > 40 ? "div.q-field.wide" : "div.q-field"),
          h("label.q-label", { for: `item-${f.key}` }, f.label, f.required ? h("span.req", { "aria-hidden": "true" }, " *") : null),
          f.help ? h("p.q-help", f.help) : null,
          c,
        ),
      ),
    ),
    err,
    h(
      "div.form-actions",
      onDelete ? h("button.btn.danger", { type: "button", onclick: async () => { try { await onDelete(); dlg.close(); } catch (x) { err.textContent = x.message; } } }, icon("trash-2", { size: 16 }), h("span.btn-label", "Remove")) : null,
      h("span.spacer"),
      h("button.btn", { type: "button", onclick: () => dlg.close() }, h("span.btn-label", "Cancel")),
      h("button.btn.primary", { type: "submit" }, h("span.btn-label", "Save")),
    ),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    err.textContent = "";
    const out = {};
    for (const [f, c] of controls) {
      const v = readField(f, c);
      if (f.required && (v == null || v === "")) {
        err.textContent = `Please fill in "${f.label}".`;
        (c.querySelector?.("input,select,textarea") || c).focus?.();
        return;
      }
      if (item || v != null) out[f.key] = v;
    }
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      await onSave(out);
      dlg.close();
    } catch (x) {
      err.textContent = x.message;
    } finally {
      btn.disabled = false;
    }
  });
  const dlg = modal(title, form, { wide: true });
  dlg.classList.add("q-dialog");
  controls[0]?.[1]?.focus?.();
  return dlg;
}

function groupControl(view, q, pid, adapter, after) {
  const key = valueKey(q.key, pid);
  const items = view.groups[key] || [];
  const noneKey = valueKey(q.key + ".none", pid);
  const noun = q.itemNoun || "item";
  const add = () =>
    itemDialog(view, q, {
      title: `Add ${noun}`,
      onSave: async (item) => after(await adapter.addItem(q.key, pid, item)),
    });
  const list = h(
    "ul.q-items",
    items.map((it) =>
      h(
        "li.q-item",
        h("span.q-item-text", itemText(q, it, view) || `(${noun})`),
        h(
          "span.q-item-actions",
          h("button.btn.small.ghost", { type: "button", onclick: () => itemDialog(view, q, { item: it, title: `Edit ${noun}`, onSave: async (v) => after(await adapter.updateItem(q.key, it.id, v)), onDelete: async () => after(await adapter.removeItem(q.key, it.id)) }) }, icon("pencil", { size: 14 }), h("span.btn-label", "Edit")),
        ),
      ),
    ),
  );
  return h(
    "div.q-group",
    items.length ? list : null,
    h(
      "div.q-group-foot",
      h("button.btn.small", { type: "button", onclick: add }, icon("plus", { size: 14 }), h("span.btn-label", items.length ? `Add another ${noun}` : `Add ${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`)),
      items.length
        ? null
        : h("label.q-none", h("input", { type: "checkbox", checked: view.values[noneKey] === true, onchange: async (e) => after(await adapter.saveAnswers({ [noneKey]: e.target.checked ? true : null })) }), h("span", "None to list")),
    ),
  );
}

function uploadControl(view, q, adapter, after) {
  const files = view.groups[q.key] || [];
  const noneKey = q.key + ".none";
  const input = h("input.q-file", { type: "file", id: domId(q.key, null), accept: ".pdf,.jpg,.jpeg,.png,.heic,.doc,.docx,.txt" });
  const kind = select(
    [
      { value: "will", label: "Will" },
      { value: "trust", label: "Trust" },
      { value: "poa", label: "Power of attorney" },
      { value: "deed", label: "Deed" },
      { value: "policy", label: "Insurance policy" },
      { value: "statement", label: "Statement or beneficiary form" },
      { value: "other", label: "Something else" },
    ],
    "other",
    { "aria-label": "What is it?" },
  );
  const status = h("span.q-upload-status", { role: "status" });
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    status.textContent = `Uploading ${file.name}…`;
    try {
      const v = await adapter.upload(file, { kind: kind.value, title: file.name });
      status.textContent = "Uploaded.";
      after(v);
    } catch (x) {
      status.textContent = x.message;
    }
  });
  return h(
    "div.q-group.q-upload",
    files.length ? h("ul.q-items", files.map((f) => h("li.q-item", icon("file-text", { size: 16 }), h("span.q-item-text", f.title)))) : null,
    h("div.q-upload-row", h("label.q-sub", h("span", "What is it?"), kind), h("label.btn.small.q-file-btn", icon("upload", { size: 14 }), h("span.btn-label", "Choose a file"), input)),
    status,
    files.length ? null : h("label.q-none", h("input", { type: "checkbox", checked: view.values[noneKey] === true, onchange: async (e) => after(await adapter.saveAnswers({ [noneKey]: e.target.checked ? true : null })) }), h("span", "Nothing to upload")),
  );
}

// ------------------------------------------------------------------ one question, one section

function questionBlock(view, s, q, adapter, after, saved) {
  const qs = questionState(view, s.id, q.key);
  const labelId = domId(q.key, null, "label");
  if (q.type === "info") return h("div.q-info", q.label, q.help ? h("p.q-help", q.help) : null);
  const control = (pid) => {
    const id = domId(q.key, pid);
    const vk = valueKey(q.key, pid);
    const value = view.values[vk];
    const save = async (v) => {
      saved("saving");
      try {
        const nv = await adapter.saveAnswers({ [vk]: v === "" ? null : v });
        saved("saved");
        after(nv, id);
      } catch (x) {
        saved("error", x.message);
      }
    };
    switch (q.type) {
      case "group":
        return groupControl(view, q, pid, adapter, after);
      case "upload":
        return uploadControl(view, q, adapter, after);
      case "yesno":
        return yesNo(value, id, save, labelId);
      case "choice":
        return choice(q, value, id, save, labelId);
      case "multi":
        return multi(q, value, id, save, labelId);
      case "address":
        return addressControl(value, id, save);
      case "ssn":
        return ssnControl(value, id, save);
      default:
        return textControl(q, value, id, save);
    }
  };
  const head = h(
    "div.q-head",
    h(q.perClient || ["yesno", "choice", "multi", "group", "address"].includes(q.type) ? "p.q-label" : "label.q-label", { id: labelId, for: q.perClient ? null : domId(q.key, null) }, q.label, q.required ? h("span.req", { "aria-hidden": "true", title: "Needed" }, " *") : null),
    q.help ? h("p.q-help", q.help) : null,
  );
  if (!q.perClient) return h("div.q-block" + (q.type === "group" ? ".is-group" : ""), { dataset: { key: q.key } }, head, control(null));
  const cols = view.clients.map((c) =>
    qs.visibleFor.includes(c.id)
      ? h("div.q-col", h(q.type === "group" ? "p.q-who" : "label.q-who", { for: q.type === "group" ? null : domId(q.key, c.id) }, c.firstName), control(c.id))
      : h("div.q-col.is-skipped", h("p.q-who", c.firstName), h("p.q-help", "Not needed")),
  );
  return h("div.q-block.is-pair" + (view.clients.length > 1 ? ".two" : ""), { dataset: { key: q.key } }, head, h("div.q-pair", cols));
}

/**
 * The form for one section. Returns a node that keeps itself current: after each save it takes
 * the new view, tells opts.onView, and redraws itself only when the set of visible questions changed.
 */
export function sectionForm(initialView, sectionId, adapter, opts = {}) {
  let view = initialView;
  const root = h("div.q-section");
  const status = h("span.q-saved", { role: "status", "aria-live": "polite" });
  const saved = (state, msg) => {
    status.className = "q-saved is-" + state;
    replace(status, state === "saving" ? "Saving…" : state === "saved" ? [icon("check", { size: 14 }), " Saved"] : msg || "Couldn't save");
  };
  const draw = (focusId) => {
    const s = view.questionnaire.sections.find((x) => x.id === sectionId);
    const st = sectionState(view, sectionId);
    const blocks = s.questions.filter((q) => questionState(view, sectionId, q.key)?.visibleFor.length).map((q) => questionBlock(view, s, q, adapter, after, saved));
    replace(root, opts.hideIntro || !s.intro ? null : h("p.q-intro", s.intro), blocks.length ? blocks : h("p.q-help", "Nothing to answer here for now."), opts.statusSlot === false ? null : status);
    if (!st?.visible && opts.showHidden !== true) root.prepend(h("p.q-help", "This section doesn't apply based on the answers so far."));
    if (focusId) document.getElementById(focusId)?.focus?.();
  };
  const after = (nv, focusId) => {
    if (!nv) return adapter.reload?.().then((v) => after(v, focusId));
    const before = signature(view, sectionId);
    view = nv;
    opts.onView?.(nv);
    const active = document.activeElement?.id;
    if (signature(view, sectionId) !== before || !focusId) draw(active || focusId);
  };
  draw();
  root.statusNode = status;
  root.setView = (v) => {
    view = v;
    draw();
  };
  return root;
}

/** A read-only summary of every visible section (review page and staff tab). */
export function summary(view, { onEdit = null, sections = null } = {}) {
  return (sections || visibleSections(view)).map((s) => {
    const st = sectionState(view, s.id);
    const rows = [];
    for (const q of s.questions) {
      const qs = questionState(view, s.id, q.key);
      if (!qs?.visibleFor.length || q.type === "info") continue;
      const cell = (pid) => {
        if (q.perClient && !qs.visibleFor.includes(pid)) return h("span.muted", "—");
        if (q.type === "group" || q.type === "upload") {
          const items = view.groups[valueKey(q.key, pid)] || [];
          if (!items.length) return view.values[valueKey(q.key + ".none", pid)] ? h("span.muted", "None") : h("span" + (q.required ? ".q-missing" : ".muted"), q.required ? "Needed" : "Not answered");
          return h("ul.q-sum-items", items.map((it) => h("li", q.type === "upload" ? it.title : itemText(q, it, view))));
        }
        const t = answerText(q, view.values[valueKey(q.key, pid)], view);
        return t ? h("span.q-sum-val", t) : h("span" + (q.required ? ".q-missing" : ".muted"), q.required ? "Needed" : "Not answered");
      };
      rows.push(
        h(
          "div.q-sum-row" + (view.clients.length > 1 ? (q.perClient ? ".two" : ".two.span") : ""),
          h("div.q-sum-q", q.label),
          q.perClient ? view.clients.map((c) => h("div.q-sum-a", view.clients.length > 1 ? h("span.q-sum-who", c.firstName) : null, cell(c.id))) : h("div.q-sum-a", cell(null)),
        ),
      );
    }
    return h(
      "section.q-sum",
      { dataset: { section: s.id } },
      h(
        "header.q-sum-head",
        h("h3", s.title),
        h("span.q-sum-progress" + (st.complete ? ".is-done" : ""), st.complete ? [icon("circle-check", { size: 14 }), " Complete"] : `${st.done} of ${st.total}`),
        onEdit ? h("button.btn.small.ghost", { type: "button", onclick: () => onEdit(s.id) }, icon("pencil", { size: 14 }), h("span.btn-label", "Edit")) : null,
      ),
      view.clients.length > 1 ? h("div.q-sum-names", h("span"), view.clients.map((c) => h("span", c.firstName))) : null,
      rows,
    );
  });
}
