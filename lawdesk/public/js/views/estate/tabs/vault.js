// "Vault" tab: the client's documents (stored through the documents module), who receives each
// one and when, the access log, storage used, the printable Emergency Card and the inventory export.

import { h, toast, modal, select, replace } from "../../../dom.js";
import { get, post, patch, del } from "../../../api.js";
import { card, pill, callout, button, iconButton, emptyState, useStyles, stat, field, progressBar } from "../../../ui/components.js";
import { dataTable } from "../../../ui/table.js";
import { icon as iconSvg } from "../../../ui/icons.js";
import { sendFile, fmtSize } from "../../../upload.js";
import { registerTab } from "../registry.js";
import { fullName, personOptions, fmtDay } from "../shared.js";

export const VAULT_KIND_LABELS = {
  will: "Will",
  trust: "Trust",
  financial_poa: "Financial power of attorney",
  healthcare_poa: "Health care power of attorney",
  living_will: "Living will",
  dnr: "DNR / TPOPP",
  deed: "Deed",
  insurance_policy: "Insurance policy",
  statement: "Account statement",
  beneficiary_form: "Beneficiary form",
  tax_return: "Tax return",
  id_document: "ID document",
  funeral_wishes: "Funeral wishes",
  letter_of_instruction: "Letter of instruction",
  other: "Other",
};
const RELEASE_LABELS = { never: "Firm keeps it", now: "Released now", incapacity: "On incapacity", death: "On death" };
const RELEASE_TONES = { never: "neutral", now: "success", incapacity: "warning", death: "info" };
const kindLabel = (k) => VAULT_KIND_LABELS[k] ?? k;

const ACTION_LABELS = {
  view: "Viewed",
  download: "Downloaded",
  upload: "Uploaded",
  reveal: "Showed a stored password",
  vault_item_removed: "Removed an item",
  emergency_card_issued: "Issued an emergency card",
  emergency_card_revoked: "Revoked an emergency card",
  emergency_card_viewed: "Emergency card page opened",
  acquisition_run: "Started an import",
  acquisition_review: "Reviewed an import",
  sent_to_ai: "Sent a document to AI reading",
  plaid_link_started: "Started a bank link",
  plaid_unlinked: "Removed a bank link",
};
const actionLabel = (a) => (a.startsWith("release:") ? `Handed over (${a.slice(8).replace(/_/g, " ")})` : ACTION_LABELS[a] ?? a.replace(/_/g, " "));

registerTab({
  id: "vault",
  label: "Vault",
  icon: "vault",
  order: 50,
  count: (b) => (b.vault || []).length,
  render: async (ctx) => {
    useStyles("estate-vault");
    const { hid, bundle: b } = ctx;
    const people = b.people;
    const byId = new Map(people.map((p) => [p.id, p]));
    const clients = people.filter((p) => p.role === "client" || p.role === "spouse");
    const [items, usage, log, cards] = await Promise.all([
      get(`/estate/households/${hid}/vault`),
      get(`/estate/households/${hid}/vault-usage`),
      get(`/estate/households/${hid}/access-log`),
      get(`/estate/households/${hid}/emergency-cards`),
    ]);
    const base = `/api/estate/households/${hid}`;
    const fileHref = (it, inline) => `${base}/vault/${it.id}/file${inline ? "?inline=1" : ""}`;
    const names = (ids) => (ids || []).map((id) => byId.get(Number(id))?.firstName || fullName(byId.get(Number(id)))).filter(Boolean).join(", ");

    // ------------------------------------------------------------ add / edit dialog
    function itemDialog(it = null) {
      const fileIn = h("input", { type: "file", id: "vault-file" });
      const kind = select(Object.entries(VAULT_KIND_LABELS).map(([value, label]) => ({ value, label })), it?.kind ?? "will", { id: "vault-kind" });
      const title = h("input", { id: "vault-title", value: it?.title ?? "", placeholder: "e.g. Last Will of Robert Hayes, signed 2024" });
      const owner = select(personOptions(clients, "Both / household"), it?.ownerPersonId ?? "", { id: "vault-owner" });
      const where = h("input", { id: "vault-where", value: it?.originalLocation ?? "", placeholder: "e.g. Firm safe, envelope 2024-117" });
      const on = select(Object.entries(RELEASE_LABELS).map(([value, label]) => ({ value, label })), it?.releaseOn ?? "never", { id: "vault-release-on" });
      const chosen = new Set((it?.releaseTo ?? []).map(Number));
      const recips = h(
        "div.vault-recipients",
        people
          .filter((p) => p.role !== "client" && p.role !== "spouse")
          .concat(clients)
          .map((p) =>
            h(
              "label.estate-check",
              h("input", { type: "checkbox", value: p.id, checked: chosen.has(p.id) }),
              h("span", fullName(p), p.relationship ? h("span.muted", ` · ${p.relationship}`) : null),
            ),
          ),
      );
      const notes = h("textarea", { id: "vault-notes", rows: 2, value: it?.notes ?? "" });
      const prog = h("div.vault-progress");
      const err = h("p.error-text", { role: "alert" });
      const form = h(
        "form.estate-form.modal-body",
        h(
          "div.estate-grid",
          field(it?.file ? "Replace the file (optional)" : it ? "Add a file (optional)" : "File (optional)", fileIn, { className: "wide", hint: it ? null : "Leave empty to record a document you hold only on paper." }),
          field("Kind", kind, { required: true }),
          field("Title", title, { hint: "Left blank, the file name is used." }),
          field("Whose document", owner),
          field("Where the original is kept", where),
          field("Release", on, { hint: "When the people chosen below may receive it." }),
          h("div.field.wide", h("span.field-label", "Release to"), recips),
          field("Notes", notes, { className: "wide" }),
        ),
        prog,
        err,
        h("div.form-actions", h("span.spacer"), button("Cancel", { onclick: () => dlg.close() }), button(it ? "Save" : "Add to vault", { variant: "primary", type: "submit" })),
      );
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        err.textContent = "";
        const meta = {
          kind: kind.value,
          title: title.value.trim(),
          ownerPersonId: owner.value ? Number(owner.value) : null,
          originalLocation: where.value.trim() || null,
          releaseOn: on.value,
          releaseTo: [...recips.querySelectorAll("input:checked")].map((c) => Number(c.value)),
          notes: notes.value.trim() || null,
        };
        if (meta.releaseOn !== "never" && !meta.releaseTo.length) {
          err.textContent = "Choose who receives it, or set Release to “Firm keeps it”.";
          return;
        }
        const f = fileIn.files[0];
        const onProgress = (x) => replace(prog, progressBar(Math.round(x * 100), 100, { text: false, label: "Uploading" }));
        try {
          if (!it) {
            if (f) {
              const fields = { ...meta, releaseTo: JSON.stringify(meta.releaseTo) };
              if (!fields.ownerPersonId) delete fields.ownerPersonId;
              if (!fields.title) delete fields.title;
              await sendFile(`/estate/households/${hid}/vault/upload`, f, fields, { onProgress });
            } else {
              if (!meta.title) throw new Error("Give it a title");
              await post(`/estate/households/${hid}/vault`, meta);
            }
          } else {
            if (f) await sendFile(`/estate/households/${hid}/vault/${it.id}/upload`, f, {}, { onProgress });
            await patch(`/estate/households/${hid}/vault/${it.id}`, { ...meta, title: meta.title || it.title });
          }
          dlg.close();
          toast(it ? "Saved" : "Added to the vault");
          await ctx.reload();
        } catch (x) {
          err.textContent = x.message;
          replace(prog);
        }
      });
      const dlg = modal(it ? `Edit: ${it.title}` : "Add to the vault", form, { wide: true });
      return dlg;
    }

    async function removeItem(it) {
      if (!confirm(`Remove “${it.title}” from the vault? Its file stays in the matter's documents.`)) return;
      await del(`/estate/households/${hid}/vault/${it.id}`);
      toast("Removed");
      await ctx.reload();
    }

    async function readItem(it) {
      const r = await post(`/estate/households/${hid}/vault/${it.id}/read`, { method: "rules" });
      if (r.status === "failed") toast([`Nothing read from ${it.title}`, r.error], { error: true });
      else {
        toast([`${r.counts.total} suggestion${r.counts.total === 1 ? "" : "s"} to review`, "Open Import data to accept or reject them."], { icon: "clipboard-list", action: { label: "Review", run: () => ctx.go("import") } });
      }
    }

    // ------------------------------------------------------------ documents table
    const addBtn = button("Add to vault", { icon: "upload", size: "sm", variant: "primary", onclick: () => itemDialog() });
    const docsBody = items.length
      ? dataTable({
          rows: items,
          label: "Vault items",
          noun: ["item", "items"],
          search: { placeholder: "Search the vault", text: (it) => [it.title, kindLabel(it.kind), it.originalLocation, it.file?.name] },
          filters: [addBtn],
          columns: [
            { key: "title", label: "Document", sort: (it) => it.title, render: (it) => h("div.vault-title", h("strong", it.title), h("span.muted", kindLabel(it.kind), it.ownerPersonId ? ` · ${byId.get(it.ownerPersonId)?.firstName ?? ""}` : "")) },
            { key: "where", label: "Original kept", render: (it) => it.originalLocation || h("span.muted", "Not recorded") },
            {
              key: "release",
              label: "Release",
              sort: (it) => it.releaseOn,
              render: (it) => h("div.vault-release", pill(RELEASE_LABELS[it.releaseOn] ?? "Firm keeps it", RELEASE_TONES[it.releaseOn] ?? "neutral"), it.releaseTo?.length ? h("span.muted", `to ${names(it.releaseTo)}`) : null),
            },
            {
              key: "file",
              label: "File",
              render: (it) =>
                it.file
                  ? h(
                      "div.vault-file",
                      h("a", { href: fileHref(it, true), target: "_blank", rel: "noopener" }, it.file.name),
                      h("span.muted", `${fmtSize(it.file.size)}${it.file.version > 1 ? ` · version ${it.file.version}` : ""}`),
                    )
                  : h("span.muted", "Paper only"),
            },
            {
              key: "_act",
              label: "",
              render: (it) =>
                h(
                  "div.vault-actions",
                  it.file ? h("a.icon-btn.sm", { href: fileHref(it, false), "aria-label": `Download ${it.title}`, title: "Download (logged)" }, iconSvg("download")) : null,
                  it.file && /pdf|text/.test(it.file.mime) ? iconButton("file-text", "Read its details into the file", { size: "sm", onclick: () => readItem(it) }) : null,
                  iconButton("pencil", `Edit ${it.title}`, { size: "sm", onclick: () => itemDialog(it) }),
                  iconButton("trash-2", `Remove ${it.title}`, { size: "sm", onclick: () => removeItem(it) }),
                ),
            },
          ],
        })
      : emptyState({ icon: "vault", title: "Nothing in the vault yet", body: "Upload signed documents, or record originals held on paper and where they are kept.", action: addBtn, compact: true });

    // ------------------------------------------------------------ release view
    const releaseSlot = h("div");
    const assume = new Set();
    async function drawRelease() {
      const q = [...assume].map((a) => `assume=${encodeURIComponent(a)}`).join("&");
      const r = await get(`/estate/households/${hid}/vault-release${q ? "?" + q : ""}`);
      const toggles = r.clients.flatMap((c) =>
        [
          ["incapacity", `${c.firstName} is incapacitated`, c.incapacitatedOn],
          ["death", `${c.firstName} has died`, c.deceasedOn],
        ].map(([ev, text, recorded]) =>
          h(
            "label.estate-check.vault-toggle",
            h("input", {
              type: "checkbox",
              checked: !!recorded || assume.has(`${ev}:${c.id}`),
              disabled: !!recorded,
              onchange: (e) => {
                e.target.checked ? assume.add(`${ev}:${c.id}`) : assume.delete(`${ev}:${c.id}`);
                drawRelease();
              },
            }),
            h("span", text, recorded ? h("span.muted", ` (recorded ${fmtDay(recorded)})`) : null),
          ),
        ),
      );
      const recipients = r.recipients.filter((p) => p.items.length);
      replace(
        releaseSlot,
        h(
          "div.vault-preview-bar",
          h("span.field-label", r.events.length ? "Recorded: " + r.events.join("; ") + ". Preview more:" : "Preview as if:"),
          h("div.vault-toggles", toggles),
        ),
        r.assumed.length ? callout({ tone: "info", title: "Preview only", body: `Showing what would be released after the ${r.assumed.join(" and ")}. Nothing is recorded or sent.` }) : null,
        recipients.length
          ? h(
              "div.vault-recipient-grid",
              recipients.map((p) =>
                h(
                  "section.vault-recipient",
                  h(
                    "header",
                    h("strong", p.name),
                    h("span.muted", [p.relationship, ...p.roles.map((x) => `${x.role.replace(/_/g, " ")}${x.forName ? ` for ${x.forName}` : ""}`)].filter(Boolean).join(" · ")),
                    pill(`${p.releasedCount} of ${p.items.length} released`, p.releasedCount ? "success" : "neutral"),
                  ),
                  h(
                    "ul.vault-recipient-items",
                    p.items.map((it) =>
                      h(
                        "li" + (it.released ? ".is-released" : ""),
                        h("span.vault-dot", { "aria-hidden": "true" }),
                        h("div", h("span", it.title, it.hasFile ? null : h("span.muted", " (paper)")), h("span.muted.vault-when", it.when + (it.originalLocation ? ` · original: ${it.originalLocation}` : ""))),
                        it.released && !it.preview ? button("Record hand-over", { size: "sm", onclick: () => handOver(it, p) }) : null,
                      ),
                    ),
                  ),
                ),
              ),
            )
          : emptyState({ icon: "users", title: "No one receives anything yet", body: "Choose release rules and recipients on each vault item.", compact: true }),
        r.unassigned.length ? callout({ tone: "warning", title: "Release rule with no recipient", body: r.unassigned.map((x) => x.title).join(", ") }) : null,
      );
    }
    function handOver(it, p) {
      const method = select(
        [
          { value: "email", label: "By email" },
          { value: "in_person", label: "In person" },
          { value: "mail", label: "By mail" },
          { value: "portal", label: "Through the client portal" },
          { value: "other", label: "Other" },
        ],
        "in_person",
      );
      const note = h("input", { placeholder: "Optional, e.g. original handed to Sarah at the office" });
      const form = h(
        "form.estate-form.modal-body",
        h("p", `Record that “${it.title}” was given to ${p.name}. This goes in the access log.`),
        h("div.estate-grid", field("How", method), field("Note", note)),
        h("div.form-actions", h("span.spacer"), button("Cancel", { onclick: () => dlg.close() }), button("Record", { variant: "primary", type: "submit" })),
      );
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        await post(`/estate/households/${hid}/vault/${it.id}/release`, { personId: p.personId, method: method.value, note: note.value.trim() || null });
        dlg.close();
        toast("Hand-over recorded");
        await ctx.reload();
      });
      const dlg = modal("Record hand-over", form);
    }

    // ------------------------------------------------------------ emergency cards
    function cardsBody() {
      if (!clients.length) return emptyState({ icon: "user", title: "Add the clients first", compact: true });
      return h(
        "div.vault-cards",
        clients.map((c) => {
          const active = cards.find((x) => x.personId === c.id && x.active);
          if (c.deceasedOn && !active) return h("div.vault-card-row", h("div", h("strong", fullName(c)), h("span.muted", `Died ${fmtDay(c.deceasedOn)}; no card needed`)));
          return h(
            "div.vault-card-row",
            h(
              "div",
              h("strong", fullName(c)),
              h("span.muted", active ? `Card issued ${fmtDay(active.createdAt.slice(0, 10))}${active.createdByName ? ` by ${active.createdByName}` : ""}` : "No card issued"),
            ),
            h(
              "div.vault-actions",
              active ? button("Print", { size: "sm", icon: "file-text", href: `${base}/emergency-cards/${active.id}/print`, target: "_blank", rel: "noopener" }) : null,
              button(active ? "Issue a new card" : "Issue card", { size: "sm", variant: active ? "secondary" : "primary", onclick: () => issueCard(c, active) }),
              active ? button("Revoke", { size: "sm", variant: "danger", onclick: () => revokeCard(active) }) : null,
            ),
          );
        }),
      );
    }
    function issueCard(c, active) {
      const notes = h("textarea", { rows: 2, maxlength: 500, placeholder: "Optional, e.g. allergic to penicillin. Shown on the card's web page." });
      const form = h(
        "form.estate-form.modal-body",
        h("p", "The wallet card lists the health care agents, where the health care documents are kept and the key contacts. Its QR code opens a page on this server with the same details. Anyone holding the card can open that page."),
        active ? callout({ tone: "warning", body: "The card issued earlier will stop working; its QR code will show “not active”." }) : null,
        field("Medical notes", notes, { className: "wide" }),
        h("div.form-actions", h("span.spacer"), button("Cancel", { onclick: () => dlg.close() }), button("Issue card", { variant: "primary", type: "submit" })),
      );
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const r = await post(`/estate/households/${hid}/emergency-cards`, { personId: c.id, medicalNotes: notes.value.trim() || null });
        dlg.close();
        toast("Card issued", { action: { label: "Print", run: () => window.open(`${base}/emergency-cards/${r.id}/print`, "_blank", "noopener") } });
        await ctx.reload();
      });
      const dlg = modal(`Emergency card for ${fullName(c)}`, form);
    }
    async function revokeCard(card) {
      if (!confirm("Revoke this card? Its QR code will stop showing the details.")) return;
      await del(`/estate/households/${hid}/emergency-cards/${card.id}`);
      toast("Card revoked");
      await ctx.reload();
    }

    // ------------------------------------------------------------ access log
    const logRows = log.map((l, i) => ({ ...l, _k: i }));
    const logTable = logRows.length
      ? dataTable({
          rows: logRows,
          rowKey: (r) => r._k,
          label: "Access log",
          noun: ["entry", "entries"],
          pageSize: 15,
          search: { placeholder: "Search the log", text: (l) => [l.userName, actionLabel(l.action), l.target] },
          columns: [
            { key: "at", label: "When", sort: (l) => l.at, render: (l) => new Date(l.at).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) },
            { key: "who", label: "Who", render: (l) => l.userName || (l.viaPortal ? "Client (portal)" : h("span.muted", "Public page")) },
            { key: "what", label: "What", render: (l) => actionLabel(l.action) },
            { key: "item", label: "Item", render: (l) => targetText(l.target) },
          ],
          sort: { key: "at", dir: "desc" },
        })
      : emptyState({ icon: "history", title: "No access recorded yet", compact: true });
    function targetText(t) {
      if (!t) return "";
      const m = /^vault:(\d+)(?:>person:(\d+))?$/.exec(t);
      if (m) {
        const it = items.find((x) => x.id === Number(m[1]));
        return [it ? it.title : `Removed item #${m[1]}`, m[2] ? `to ${fullName(byId.get(Number(m[2])))}` : null].filter(Boolean).join(" ");
      }
      const p = /^person:(\d+)$/.exec(t);
      if (p) return fullName(byId.get(Number(p[1])));
      const a = /^acquisition:(\d+)$/.exec(t);
      if (a) return `Import #${a[1]}`;
      const c = /^card:(\d+)$/.exec(t);
      if (c) return `Emergency card #${c[1]}`;
      return t.replace(/^(\w+):/, (_, k) => k.replace(/_/g, " ") + " ");
    }

    // ------------------------------------------------------------ layout
    const releasedNow = items.filter((it) => it.releaseOn === "now").length;
    const page = h(
      "div.estate-stack.vault-page",
      h(
        "div.stats-row",
        stat({ label: "Items", value: items.length, icon: "vault", hint: `${items.filter((i) => i.file).length} with a stored file` }),
        stat({ label: "Released now", value: releasedNow, icon: "eye", hint: "Recipients may have these today" }),
        h(
          "div.stat.stat-v2.vault-usage",
          h("span.stat-top", h("span.stat-label", "Storage used")),
          h("span.stat-n", usage.used),
          progressBar(Math.round(usage.pct), 100, { text: false, label: `${usage.pct}% of the ${usage.limit} limit` }),
          h("span.stat-hint", `of ${usage.limit} · ${usage.versions} file version${usage.versions === 1 ? "" : "s"}`),
        ),
      ),
      card({ title: "Documents", subtitle: "Files are kept in the matter's documents (folder “Estate vault”). Every view and download is logged.", icon: "vault", flush: true, body: docsBody }),
      card({ title: "Who receives what", subtitle: "What each person would receive under the release rules, once a death or incapacity is recorded under Family & fiduciaries.", icon: "users", body: releaseSlot }),
      h(
        "div.estate-cols",
        card({ title: "Emergency card", subtitle: "A printable wallet card with a QR code that opens a page on the firm's server.", icon: "shield-check", body: cardsBody() }),
        card({
          title: "Inventory",
          subtitle: "Assets, debts, online accounts and vault documents in one list.",
          icon: "clipboard-list",
          body: h(
            "div.vault-actions.vault-export",
            button("Printable inventory", { icon: "file-text", href: `${base}/inventory.html`, target: "_blank", rel: "noopener" }),
            button("Download CSV", { icon: "file-spreadsheet", href: `${base}/inventory.csv` }),
          ),
        }),
      ),
      card({ title: "Access log", subtitle: "Who opened, downloaded, released or changed this client's estate records.", icon: "history", flush: true, body: logTable }),
    );
    await drawRelease();
    return page;
  },
});

