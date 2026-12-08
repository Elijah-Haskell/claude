// "Clio & WealthCounsel" tab on a client file: what is linked where, send / get changes now,
// differences waiting for a person to choose, and the sync history.

import { h, replace, toast, fmtTime } from "../../../dom.js";
import { get, post } from "../../../api.js";
import { button, card, callout, pill, emptyState, useStyles, withLoading } from "../../../ui/components.js";
import { dataTable } from "../../../ui/table.js";
import { registerTab } from "../registry.js";

const FIELD = { firstName: "First name", middleName: "Middle name", lastName: "Last name", dob: "Date of birth", email: "Email", phone: "Phone", address: "Address" };
const SYSTEM = { clio: "Clio", wealthcounsel: "WealthCounsel" };
const KIND = { matter: "Matter", contact: "Contact", task: "Task", calendar_entry: "Calendar entry", note: "Note", document: "Document" };

export function showValue(field, v) {
  if (v == null || v === "") return h("span.muted", "(blank)");
  if (field === "address") {
    try {
      const a = JSON.parse(v);
      return [a.line1, a.line2, a.city, [a.state, a.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    } catch {
      return String(v);
    }
  }
  return String(v);
}

function when(iso) {
  return iso ? fmtTime(iso) : "never";
}

function linkList(links) {
  if (!links.length) return h("p.muted.esync-none", "Nothing linked yet.");
  const groups = [
    ["Matters", links.filter((l) => l.remoteType === "matter")],
    ["Contacts", links.filter((l) => l.remoteType === "contact")],
    ["Deadlines", links.filter((l) => l.remoteType === "task" || l.remoteType === "calendar_entry")],
    ["Notes and documents", links.filter((l) => l.remoteType === "note" || l.remoteType === "document")],
  ].filter(([, xs]) => xs.length);
  return h(
    "div.esync-links",
    groups.map(([title, xs]) =>
      h(
        "div.esync-group",
        h("h3", `${title} (${xs.length})`),
        h(
          "ul",
          xs.slice(0, title === "Deadlines" ? 6 : 20).map((l) =>
            h(
              "li",
              l.url ? h("a", { href: l.url, target: "_blank", rel: "noopener" }, l.label) : h("span", l.label),
              h("span.muted", ` ${KIND[l.remoteType] ?? l.remoteType} ${l.remoteId}`),
              l.demo ? pill("Demo", "neutral", { dot: false }) : null,
            ),
          ),
          xs.length > 6 && title === "Deadlines" ? h("li.muted", `and ${xs.length - 6} more`) : null,
        ),
      ),
    ),
  );
}

function statusLine(s, label) {
  return h(
    "div.esync-status",
    s.last ? pill(s.last.ok ? "Last sync worked" : "Last sync had problems", s.last.ok ? "success" : "danger") : pill("Not synced yet", "neutral"),
    h("span.muted", s.last ? `${s.last.direction === "push" ? "Sent" : "Received"} ${when(s.last.at)}` : `Nothing has been exchanged with ${label} for this file.`),
  );
}

async function act(btn, fn, done) {
  try {
    await withLoading(btn, fn);
    await done();
  } catch (x) {
    toast(x.message, { error: true });
    await done();
  }
}

registerTab({
  id: "sync",
  label: "Clio & WealthCounsel",
  icon: "refresh-cw",
  order: 90,
  count: () => null,
  render: async (ctx) => {
    useStyles("estate-sync");
    const root = h("div.estate-stack.esync");
    const draw = async (st) => {
      st ??= await get(`/estate/households/${ctx.hid}/sync`);
      const reload = async () => {
        await draw();
        await ctx.reload();
      };
      const run = (path, msg) => (e) =>
        act(e.currentTarget, async () => {
          const r = await post(`/estate/households/${ctx.hid}/sync/${path}`);
          const res = r.result || {};
          toast(msg(res));
        }, reload);

      // ---------------------------------------------------------- Clio
      const c = st.clio;
      const clioBody = [];
      if (!c.configured) clioBody.push(callout({ tone: "info", title: "Clio isn't set up on this server", body: "An administrator adds the Clio app's keys to the server, then connects it under Settings.", action: h("a.btn.small", { href: "#/settings/estate-sync" }, "Sync settings") }));
      else if (!c.connected) clioBody.push(callout({ tone: "warning", title: "Not connected to Clio", body: "Connect Lawdesk to the firm's Clio account in Settings first.", action: h("a.btn.small", { href: "#/settings/estate-sync" }, "Sync settings") }));
      clioBody.push(statusLine(c, "Clio"), linkList(c.links));
      const clioCard = card({
        title: "Clio",
        icon: "briefcase",
        subtitle: "Contacts, the matter, key facts, the intake summary and deadlines",
        body: h("div", h(
          "div.esync-actions.esync-toolbar",
          button("Get changes", { size: "sm", icon: "download", disabled: !c.connected, onclick: run("clio/pull", (r) => `Checked ${r.checked ?? 0} Clio records: ${r.pulled ?? 0} changes taken${r.conflicts ? `, ${r.conflicts} to review` : ""}`) }),
          button("Send to Clio", { size: "sm", variant: "primary", icon: "upload", disabled: !c.connected, onclick: run("clio/push", (r) => `Sent to Clio: ${r.created} added, ${r.updated} updated${r.problems?.length ? `, ${r.problems.length} problems (see history)` : ""}`) }),
        ), clioBody),
      });

      // ---------------------------------------------------------- WealthCounsel
      const w = st.wealthcounsel;
      const modeText = { off: "Not set up", api: "WealthCounsel API", zapier: "Through Zapier" }[w.mode] ?? w.mode;
      const wcBody = [];
      if (w.mode === "off") wcBody.push(callout({ tone: "info", title: "WealthCounsel isn't set up", body: "Choose the API or the Zapier route under Settings. The entry sheet works either way.", action: h("a.btn.small", { href: "#/settings/estate-sync" }, "Sync settings") }));
      wcBody.push(
        w.mode === "off" ? statusLine(w, "WealthCounsel") : h("div.esync-status", pill(modeText, w.connected ? "info" : "neutral", { dot: false }), statusLine(w, "WealthCounsel")),
        linkList(w.links),
        h(
          "p.esync-sheet",
          "WealthCounsel's API takes only contacts and matters. Children, fiduciary nominations, gifts and assets go in by hand: ",
          h("a", { href: `/api/estate/households/${ctx.hid}/sync/wealthcounsel/entry-sheet`, target: "_blank", rel: "noopener" }, "open the entry sheet"),
          " (printable, in the order a drafter keys it in).",
        ),
      );
      const wcCard = card({
        title: "WealthCounsel",
        icon: "file-text",
        subtitle: "Clients and family as contacts, and the matter",
        body: h("div", h(
          "div.esync-actions.esync-toolbar",
          w.mode === "api" ? button("Get changes", { size: "sm", icon: "download", disabled: !w.connected, onclick: run("wealthcounsel/pull", (r) => `Checked ${r.checked ?? 0} WealthCounsel contacts: ${r.pulled ?? 0} changes taken`) }) : null,
          button("Send to WealthCounsel", { size: "sm", variant: "primary", icon: "upload", disabled: w.mode === "off" || !w.connected, onclick: run("wealthcounsel/push", (r) => (r.sent != null ? `Sent ${r.sent} contacts to Zapier` : `Sent to WealthCounsel: ${r.created} added, ${r.updated} updated`)) }),
        ), wcBody),
      });

      // ---------------------------------------------------------- differences
      const resolve = (cf, choice) => (e) =>
        act(e.currentTarget, async () => {
          const next = await post(`/estate/households/${ctx.hid}/sync/conflicts/${cf.id}/resolve`, { choice });
          st = next;
          toast(choice === "ours" ? `Kept Lawdesk's ${FIELD[cf.field]?.toLowerCase() ?? cf.field}` : `Took ${SYSTEM[cf.system]}'s ${FIELD[cf.field]?.toLowerCase() ?? cf.field}`);
        }, reload);
      const review = st.conflicts.length
        ? card({
            title: "Changed in both places",
            icon: "triangle-alert",
            subtitle: "Since the last sync these were changed here and in the other system. Choose which to keep; nothing is overwritten until you do.",
            flush: true,
            body: h(
              "ul.esync-conflicts",
              st.conflicts.map((cf) =>
                h(
                  "li.esync-conflict",
                  h("div.esync-conflict-head", h("strong", cf.who || "Someone"), h("span", ` · ${FIELD[cf.field] ?? cf.field}`), pill(SYSTEM[cf.system], "warning", { dot: false })),
                  h(
                    "div.esync-compare",
                    h("div.esync-side", h("span.esync-side-label", "In Lawdesk"), h("span.esync-val", showValue(cf.field, cf.ours)), h("span.muted", cf.oursAt ? `changed ${when(cf.oursAt)}` : "")),
                    h("div.esync-side", h("span.esync-side-label", `In ${SYSTEM[cf.system]}`), h("span.esync-val", showValue(cf.field, cf.theirs)), h("span.muted", cf.theirsAt ? `changed ${when(cf.theirsAt)}` : "")),
                  ),
                  h("div.esync-conflict-actions", button("Keep Lawdesk's", { size: "sm", onclick: resolve(cf, "ours") }), button(`Take ${SYSTEM[cf.system]}'s`, { size: "sm", onclick: resolve(cf, "theirs") })),
                ),
              ),
            ),
          })
        : null;

      // ---------------------------------------------------------- history
      const decisions = st.decisions.length
        ? h(
            "ul.esync-decisions",
            st.decisions.slice(0, 8).map((d) =>
              h(
                "li",
                h("span.muted", when(d.resolvedAt ?? d.createdAt) + " "),
                `${d.who}: ${FIELD[d.field] ?? d.field} `,
                d.status === "took_theirs" ? `taken from ${SYSTEM[d.system]}` : `kept as in Lawdesk`,
                " (",
                showValue(d.field, d.status === "took_theirs" ? d.theirs : d.ours),
                ")",
                d.resolvedBy ? h("span.muted", ` by ${d.resolvedBy}`) : h("span.muted", " automatically"),
              ),
            ),
          )
        : null;
      const dirLabel = { push: "Sent", pull: "Received", webhook: "Received (live)" };
      const history = card({
        title: "Sync history",
        icon: "history",
        flush: true,
        body: h(
          "div",
          decisions ? h("div.esync-decisions-wrap", h("h3", "Field changes"), decisions) : null,
          dataTable({
            rows: st.log,
            rowKey: (r) => r.id,
            noun: ["entry", "entries"],
            label: "Sync history",
            pageSize: 15,
            columns: [
              { key: "at", label: "When", className: "nowrap", render: (r) => when(r.at), sort: (r) => r.at, defaultDir: "desc" },
              { key: "system", label: "With", render: (r) => SYSTEM[r.system] ?? r.system, hideOnPhone: true },
              { key: "direction", label: "", render: (r) => dirLabel[r.direction] ?? r.direction, hideOnPhone: true },
              {
                key: "summary",
                label: "What happened",
                primary: true,
                render: (r) => {
                  let extra = null;
                  try {
                    const d = r.detail ? JSON.parse(r.detail) : null;
                    if (Array.isArray(d) && d.length) extra = h("span.cell-sub", d.slice(0, 3).join(" · "));
                  } catch {
                    /* plain text */
                  }
                  return h("div.cell-stack", h("span", r.summary), extra);
                },
              },
              { key: "ok", label: "Result", render: (r) => (r.ok ? pill("OK", "success") : pill("Problem", "danger")) },
            ],
            sort: { key: "at", dir: "desc" },
            empty: emptyState({ icon: "history", title: "No sync yet", body: "Sends, received changes and problems appear here.", compact: true }),
          }),
        ),
      });
      replace(root, review, h("div.esync-cols", clioCard, wcCard), history);
    };
    try {
      await draw();
    } catch (x) {
      replace(root, callout({ tone: "danger", title: "Couldn't load the sync status", body: x.message }));
    }
    return root;
  },
});
