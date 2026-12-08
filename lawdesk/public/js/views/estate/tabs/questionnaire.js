// "Questionnaire" tab on a client file: how far the clients have got, their answers side by side,
// editing on their behalf, the invite link and email, which questionnaire they get, the
// "keep plan current" review reminders, and marking the questionnaire submitted or in review.

import { h, modal, select, toast, replace } from "../../../dom.js";
import { get, put, post, del, patch } from "../../../api.js";
import { card, button, callout, pill, progressBar, useStyles, field } from "../../../ui/components.js";
import { registerTab } from "../registry.js";
import { fmtDay, label } from "../shared.js";
import { sectionForm, summary, visibleSections, sectionState } from "../../../portal/form.js";

const FREQ = [
  { value: "off", label: "No reminders" },
  { value: "quarterly", label: "Every 3 months" },
  { value: "semiannual", label: "Every 6 months" },
  { value: "annual", label: "Once a year" },
];

function adapterFor(hid) {
  const base = `/estate/households/${hid}/questionnaire`;
  const fresh = () => get(base);
  return {
    saveAnswers: async (values) => (await put(`${base}/answers`, { values }), fresh()),
    addItem: async (key, clientId, item) => (await post(`${base}/groups/${encodeURIComponent(key)}`, { clientId, item }), fresh()),
    updateItem: async (key, id, item) => (await patch(`${base}/groups/${encodeURIComponent(key)}/${id}`, { item }), fresh()),
    removeItem: async (key, id) => (await del(`${base}/groups/${encodeURIComponent(key)}/${id}`), fresh()),
    upload: async (file, fields) => {
      const res = await fetch(`/api${base}/upload?name=${encodeURIComponent(file.name)}&kind=${encodeURIComponent(fields.kind)}&title=${encodeURIComponent(fields.title)}`, {
        method: "POST",
        headers: { "X-Requested-With": "lawdesk", "Content-Type": "application/octet-stream", Accept: "application/json" },
        credentials: "same-origin",
        body: file,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `Upload failed (${res.status})`);
      return fresh();
    },
    reload: fresh,
  };
}

function editSection(view, sid, hid, onDone) {
  const s = view.questionnaire.sections.find((x) => x.id === sid);
  const form = sectionForm(view, sid, adapterFor(hid), { showHidden: true });
  const dlg = modal(s.title, h("div.modal-body", form, h("div.form-actions", h("span.spacer"), button("Done", { variant: "primary", onclick: () => dlg.close() }))), { drawer: true, subtitle: "Changes save as you go." });
  dlg.addEventListener("close", onDone);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Link copied");
  } catch {
    toast("Select the link and copy it", { error: true });
  }
}

/** The link last made or shown on this page, per client file (the server returns it only on request). */
const shown = new Map();

function portalCard(ctx, view) {
  const link = shown.get(ctx.hid) || null;
  const hid = ctx.hid;
  const hh = view.household;
  const body = h("div.qs-stack");
  const linkBox = link?.url
    ? h(
        "div.qs-stack",
        h("div.qs-link", h("input", { value: link.url, readonly: true, "aria-label": "Client's questionnaire link", onfocus: (e) => e.target.select() }), button("Copy", { size: "sm", icon: "copy", onclick: () => copyText(link.url) })),
        h("p.qs-meta", link.expired ? pill("Expired", "danger") : `Works until ${fmtDay(link.expires.slice(0, 10))}.`, " Anyone with the link can see and change this questionnaire, so send it only to the clients."),
      )
    : hh.hasPortalLink
      ? h("p.qs-meta", hh.portalTokenExpires && Date.parse(hh.portalTokenExpires) < Date.now() ? "The link has expired." : `A link is active until ${fmtDay((hh.portalTokenExpires || "").slice(0, 10))}.`)
      : h("p.qs-meta", "No link yet. Make one to copy into your own email, or send the invite from here.");
  const newLink = async () => {
    shown.set(hid, await post(`/estate/households/${hid}/portal-link`, { days: 30 }));
    toast("New link made. Any earlier link no longer works.");
    await ctx.reload();
  };
  const invite = () => {
    const err = h("p.error-text", { role: "alert" });
    const emails = view.clients.map((c) => c.email).filter(Boolean);
    const to = h("input", { name: "to", value: emails.join(", "), required: true });
    const msg = h("textarea", { name: "message", rows: 4, placeholder: "Optional personal note at the top of the email" });
    const days = select([{ value: 14, label: "14 days" }, { value: 30, label: "30 days" }, { value: 60, label: "60 days" }, { value: 90, label: "90 days" }], 30, { name: "days" });
    const form = h(
      "form.modal-body.estate-form.qb-form",
      h("p.muted", "The email has a fresh link to the questionnaire. Any earlier link stops working. If no mail server is set up, the email is saved as a file in the outbox instead of being sent."),
      field("To", to, { hint: "Separate addresses with commas" }),
      field("Personal note", msg, { optional: true }),
      field("Link works for", days),
      err,
      h("div.form-actions", h("span.spacer"), button("Cancel", { onclick: () => dlg.close() }), button("Send invite", { variant: "primary", type: "submit", icon: "send" })),
    );
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const r = await post(`/estate/households/${hid}/portal-invite`, { to: to.value.split(/[,;\s]+/).filter(Boolean), message: msg.value || null, days: Number(days.value) });
        shown.set(hid, { url: r.url, expires: r.expires, expired: false });
        dlg.close();
        toast(["Invite queued", `To ${r.to.join(", ")}`]);
        await ctx.reload();
      } catch (x) {
        err.textContent = x.message;
      }
    });
    const dlg = modal("Email the questionnaire", form);
  };
  replace(
    body,
    h("div", h("span.muted", "Status: "), pill(label(hh.status), hh.status === "submitted" ? "warning" : hh.status === "in_progress" ? "info" : "neutral"), hh.submittedAt ? h("span.muted", ` · sent ${fmtDay(hh.submittedAt.slice(0, 10))}`) : null),
    view.lastPortalActivity ? h("p.qs-meta", `Last client activity: ${fmtDay(view.lastPortalActivity.at.slice(0, 10))}`) : null,
    view.lastInviteAt ? h("p.qs-meta", `Invite last sent ${fmtDay(view.lastInviteAt.slice(0, 10))}`) : null,
    linkBox,
    h(
      "div.qs-actions",
      button("Email invite", { variant: "primary", size: "sm", icon: "mail", onclick: invite }),
      button(hh.hasPortalLink ? "New link" : "Make link", { size: "sm", icon: "refresh-cw", onclick: newLink }),
      hh.hasPortalLink && !link?.url ? button("Show link", { size: "sm", icon: "eye", onclick: async () => { try { shown.set(hid, await get(`/estate/households/${hid}/portal-link`)); await ctx.reload(); } catch (x) { toast(x.message, { error: true }); } } }) : null,
      hh.hasPortalLink ? button("Turn off link", { size: "sm", variant: "ghost", onclick: async () => { await del(`/estate/households/${hid}/portal-link`); shown.delete(hid); toast("Link turned off"); await ctx.reload(); } }) : null,
    ),
    h(
      "div.qs-actions",
      hh.status !== "submitted" && ["invited", "in_progress"].includes(hh.status) ? button("Mark submitted", { size: "sm", icon: "check", onclick: async () => { await patch(`/estate/households/${hid}`, { status: "submitted" }); await ctx.reload(); } }) : null,
      ["invited", "in_progress", "submitted"].includes(hh.status) ? button("Start review", { size: "sm", icon: "clipboard-check", onclick: async () => { await patch(`/estate/households/${hid}`, { status: "in_review" }); toast("Marked in review"); await ctx.reload(); } }) : null,
    ),
  );
  return card({ title: "Client questionnaire link", icon: "lock", body });
}

function reviewCard(ctx, view) {
  const hh = view.household;
  const freq = select(FREQ, hh.reviewFrequency, { "aria-label": "How often" });
  const next = h("input", { type: "date", value: hh.nextReviewOn || "", "aria-label": "Next review" });
  const save = async () => {
    try {
      await put(`/estate/households/${ctx.hid}/review`, { frequency: freq.value, nextReviewOn: next.value || null });
      toast("Review reminders saved");
      await ctx.reload();
    } catch (x) {
      toast(x.message, { error: true });
    }
  };
  freq.addEventListener("change", () => ((next.value = ""), save()));
  next.addEventListener("change", save);
  const due = hh.nextReviewOn && hh.reviewFrequency !== "off" && hh.nextReviewOn <= new Date().toISOString().slice(0, 10);
  return card({
    title: "Keep the plan current",
    icon: "calendar-clock",
    subtitle: "A reminder to check the plan with the clients after life changes.",
    body: h("div.qs-stack", field("Review", freq), hh.reviewFrequency === "off" ? null : field("Next review", next), due ? callout({ tone: "warning", title: "Review due", body: "Check in with the clients about changes in family, property or wishes." }) : null),
  });
}

function chooserCard(ctx, view, list) {
  const sel = select(
    list.map((q) => ({ value: q.builtIn ? "builtin" : q.id, label: q.name + (q.isDefault ? " (firm default)" : "") })),
    view.household.questionnaireId ?? (view.questionnaire.builtIn ? "builtin" : view.questionnaire.id),
    { "aria-label": "Questionnaire" },
  );
  sel.addEventListener("change", async () => {
    await put(`/estate/households/${ctx.hid}/questionnaire/choice`, { questionnaireId: sel.value });
    toast("Questionnaire changed. Answers already given are kept.");
    await ctx.reload();
  });
  return card({ title: "Which questionnaire", icon: "list-checks", body: h("div.qs-stack", sel, h("a.qs-meta", { href: "#/estate/questionnaires" }, "Manage questionnaires")) });
}

registerTab({
  id: "questionnaire",
  label: "Questionnaire",
  icon: "list-checks",
  order: 40,
  render: async (ctx) => {
    useStyles("estate-questionnaire");
    const [view, list] = await Promise.all([get(`/estate/households/${ctx.hid}/questionnaire`), get("/estate/questionnaires")]);
    const st = view.state;
    const progress = card({
      title: "Progress",
      icon: "clipboard-check",
      flush: true,
      body: h(
        "div",
        h("div.qs-overall", h("span.qs-pct", `${st.percent}%`), progressBar(st.done, st.total, { label: "Questions answered", text: false }), st.missingRequired ? pill(`${st.missingRequired} needed`, "warning") : pill("Nothing needed", "success")),
        h(
          "ul.qs-sections",
          view.questionnaire.sections.map((s) => {
            const ss = sectionState(view, s.id);
            return h("li" + (ss.visible ? "" : ".is-hidden"), h("span.qs-sec-title", s.title), ss.visible ? progressBar(ss.done, ss.total, { label: s.title }) : h("span.muted", "Doesn't apply"));
          }),
        ),
      ),
    });
    const answers = card({
      title: "Answers",
      subtitle: view.clients.length > 1 ? `${view.clients.map((c) => c.firstName).join(" and ")}, side by side. Edit any section on the clients' behalf.` : "Edit any section on the client's behalf.",
      icon: "file-text",
      body: h("div", summary(view, { onEdit: (sid) => editSection(view, sid, ctx.hid, ctx.reload), sections: visibleSections(view) })),
    });
    return h(
      "div.qs-layout",
      h("div.estate-stack", answers),
      h("div.qs-side", progress, portalCard(ctx, view), reviewCard(ctx, view), chooserCard(ctx, view, list)),
    );
  },
});
