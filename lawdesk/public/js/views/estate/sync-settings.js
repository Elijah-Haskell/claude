// Settings > Clio and WealthCounsel sync (#/settings/estate-sync): connect Clio, choose what is
// sent and when, map Clio custom fields, webhook status, import a client file from a Clio
// matter; and WealthCounsel through its API or through Zapier.

import { h, replace, select, toast, fmtTime } from "../../dom.js";
import { get, post, put } from "../../api.js";
import { pageHeader, card, button, callout, field, pill, kv, emptyState, useStyles, withLoading, segmented, loadingBlock } from "../../ui/components.js";

const when = (iso) => (iso ? fmtTime(iso) : "never");

function check(label, checked, hint = null) {
  const input = h("input", { type: "checkbox", checked: !!checked });
  return { input, node: h("label.esync-check", input, h("span", h("span", label), hint ? h("span.field-hint", hint) : null)) };
}

async function guarded(btn, fn) {
  try {
    await withLoading(btn, fn);
  } catch (x) {
    toast(x.message, { error: true });
  }
}

export async function estateSyncSettingsView() {
  useStyles("estate");
  useStyles("estate-sync");
  const page = h("div.page.esync");
  const body = h("div.estate-stack", loadingBlock());
  page.append(
    pageHeader({
      title: "Clio and WealthCounsel sync",
      subtitle: "Keep client files, contacts and matters the same in Lawdesk, Clio and WealthCounsel",
      breadcrumbs: [{ label: "Settings", href: "#/settings" }, { label: "Clio and WealthCounsel sync" }],
    }),
    body,
  );

  async function draw() {
    let s;
    try {
      s = await get("/estate/sync/settings");
    } catch (x) {
      replace(body, callout({ tone: "danger", title: "Couldn't load the sync settings", body: x.message }));
      return;
    }
    replace(
      body,
      callout({
        tone: "warning",
        title: "Not yet tried against the real Clio or WealthCounsel",
        body: "This was built from both companies' published API documentation and tested against simulated services. Try it with a Clio developer account (Clio has no sandbox) and one test client before using it on the firm's real files.",
      }),
      clioCard(s.clio),
      s.clio.configured && s.clio.connected ? fieldsCard(s.clio) : null,
      s.clio.configured && s.clio.connected ? webhooksCard(s.clio) : null,
      s.clio.configured && s.clio.connected ? importCard() : null,
      wcCard(s.wealthcounsel),
    );
  }

  // ---------------------------------------------------------------- Clio
  function clioCard(c) {
    if (!c.configured)
      return card({
        title: "Clio",
        icon: "briefcase",
        body: h(
          "div.esync-setup",
          h("p", "Clio isn't set up on this server yet. The firm's administrator:"),
          h(
            "ol",
            h("li", "Creates a private app in Clio's developer portal (developers.clio.com) while signed in to the firm's Clio account, with read and write access to Contacts, Matters, Custom Fields, Documents, Tasks, Calendars and Notes, plus Webhooks."),
            h("li", "Adds this redirect address to the app: ", h("code", `${location.origin}/api/estate/sync/clio/oauth/callback`)),
            h("li", "Starts Lawdesk with CLIO_CLIENT_ID, CLIO_CLIENT_SECRET and CLIO_TOKEN_KEY (the same keys the Clio import uses), and LAWDESK_PUBLIC_URL for live updates."),
          ),
          h("p.muted", "Details are in docs/estate-sync.md."),
        ),
      });
    const enabled = check("Turn on Clio sync", c.enabled, "Background work (live updates, checking for changes, automatic sending) runs only while this is on.");
    const auto = check("Send a client file automatically when the client submits the questionnaire", c.autoPush);
    const autoAdmin = check("Also send after an administration event or a timeline change", c.autoPushAdmin);
    const deadlines = select(
      [
        { value: "tasks", label: "Clio tasks" },
        { value: "calendar", label: "Clio calendar entries" },
        { value: "both", label: "Both" },
        { value: "off", label: "Don't send deadlines" },
      ],
      c.deadlinesAs,
    );
    const inventory = select(
      [
        { value: "document", label: "A document on the matter" },
        { value: "note", label: "A note on the matter" },
        { value: "off", label: "Don't send it" },
      ],
      c.inventoryAs,
    );
    const policy = select(
      [
        { value: "review", label: "Ask someone to choose" },
        { value: "newest", label: "Keep the most recent change" },
      ],
      c.conflictPolicy,
    );
    const save = button("Save Clio settings", { variant: "primary" });
    save.onclick = () =>
      guarded(save, async () => {
        await put("/estate/sync/settings/clio", { enabled: enabled.input.checked, autoPush: auto.input.checked, autoPushAdmin: autoAdmin.input.checked, deadlinesAs: deadlines.value, inventoryAs: inventory.value, conflictPolicy: policy.value });
        toast("Clio settings saved");
        await draw();
      });
    const connect = button(c.connected ? "Connect again" : "Connect to Clio", { variant: c.connected ? "secondary" : "primary", icon: "external-link" });
    connect.onclick = () =>
      guarded(connect, async () => {
        const { url } = await post("/estate/sync/clio/connect");
        location.href = url;
      });
    const disconnect = button("Disconnect", { variant: "ghost" });
    disconnect.onclick = () =>
      guarded(disconnect, async () => {
        if (!confirm("Disconnect Lawdesk from Clio? This also stops the Clio import and removes the live-update subscriptions. Links between records are kept.")) return;
        await post("/estate/sync/clio/disconnect");
        toast("Disconnected from Clio");
        await draw();
      });
    return card({
      title: "Clio",
      icon: "briefcase",
      actions: h("div.esync-actions", c.connected ? disconnect : null, connect),
      body: h(
        "div.esync-form",
        c.lastError ? callout({ tone: "danger", title: "The last Clio sign-in didn't work", body: c.lastError }) : null,
        kv([
          ["Connection", c.connected ? pill(`Connected since ${when(c.connectedAt)}`, "success") : pill("Not connected", "warning")],
          ["Region", String(c.region).toUpperCase()],
          ["Redirect address", h("code", c.redirectUri)],
          ["Stored tokens", c.encrypted ? "Encrypted (CLIO_TOKEN_KEY)" : h("span.late-text", "Not encrypted: set CLIO_TOKEN_KEY")],
          ["Last check for changes", when(c.lastPollAt)],
        ]),
        h("p.muted", "The connection is shared with Settings > Import from Clio."),
        h("div.esync-checks", enabled.node, auto.node, autoAdmin.node),
        h(
          "div.esync-fields",
          field("Deadlines from the timeline go to", deadlines),
          field("The inventory goes to Clio as", inventory, { hint: "Account numbers show only their last four digits." }),
          field("When a field was changed in both places", policy, { hint: "Either way, every change is written to the client file's sync history." }),
        ),
        h("div.form-actions", save),
      ),
    });
  }

  function fieldsCard(c) {
    let clioFields = null;
    const rows = h("div.esync-map");
    const choices = {};
    const drawRows = () => {
      replace(
        rows,
        c.ourFields.map((f) => {
          const cur = c.customFields?.[f.key];
          const opts = [{ value: "", label: "Not sent" }, ...(clioFields ?? (cur ? [{ id: cur.id, name: cur.name, type: cur.type }] : [])).map((x) => ({ value: x.id, label: `${x.name} (${String(x.type).replace(/_/g, " ")})` }))];
          const sel = select(opts, cur?.id ?? "", { "aria-label": `Clio field for ${f.label}` });
          choices[f.key] = sel;
          return h("div.esync-map-row", h("span", f.label), sel);
        }),
      );
    };
    drawRows();
    const load = button("Load fields from Clio", { size: "sm", icon: "download" });
    load.onclick = () =>
      guarded(load, async () => {
        clioFields = await get("/estate/sync/clio/custom-fields");
        drawRows();
        if (!clioFields.length) toast("Clio has no matter custom fields yet. Add them in Clio's settings, then load again.");
      });
    const save = button("Save field mapping", { variant: "primary", size: "sm" });
    save.onclick = () =>
      guarded(save, async () => {
        const all = clioFields ?? Object.values(c.customFields ?? {}).filter(Boolean);
        const m = {};
        for (const [k, sel] of Object.entries(choices)) {
          const f = all.find((x) => String(x.id) === sel.value);
          if (f) m[k] = { id: f.id, name: f.name, type: f.type };
        }
        await put("/estate/sync/settings/clio", { customFields: m });
        toast("Field mapping saved");
        await draw();
      });
    return card({
      title: "Key facts on the Clio matter",
      icon: "sliders-horizontal",
      subtitle: "Pick the matter custom field in Clio that each fact should fill. Facts without a field are not sent.",
      actions: load,
      body: h("div", rows, h("div.form-actions", save)),
    });
  }

  function webhooksCard(c) {
    const setup = button("Set up live updates now", { size: "sm", icon: "refresh-cw", disabled: !c.publicUrl });
    setup.onclick = () =>
      guarded(setup, async () => {
        const r = await post("/estate/sync/clio/webhooks");
        if (r.result?.ok === false) toast(r.result.reason, { error: true });
        else toast(`Live updates: ${r.result.created} added, ${r.result.renewed} renewed${r.result.failed?.length ? `, ${r.result.failed.length} failed` : ""}`);
        await draw();
      });
    const poll = button("Check for changes now", { size: "sm", icon: "download" });
    poll.onclick = () =>
      guarded(poll, async () => {
        const r = await post("/estate/sync/clio/poll");
        toast(`Checked Clio: ${r.contacts} contacts, ${r.tasks} tasks, ${r.matters} matters changed`);
        await draw();
      });
    const tone = { active: "success", pending: "warning", failed: "danger" };
    const label = { contact: "Contacts", matter: "Matters", task: "Tasks" };
    return card({
      title: "Live updates from Clio",
      icon: "zap",
      subtitle: "Clio tells Lawdesk about changes to contacts, matters and tasks as they happen. Subscriptions last up to 31 days; Lawdesk renews them a week before they end. A check for changes also runs every few minutes in case one is missed.",
      actions: h("div.esync-actions", poll, setup),
      body: h(
        "div",
        c.publicUrl ? null : callout({ tone: "info", title: "Live updates need a public https address", body: "Clio can only reach Lawdesk once it is online at an https address (LAWDESK_PUBLIC_URL). Until then Lawdesk checks Clio for changes every few minutes while sync is on." }),
        c.webhooks.length
          ? h(
              "ul.esync-hooks",
              c.webhooks.map((w) =>
                h("li", h("strong", label[w.model] ?? w.model), pill(w.status === "active" ? "Working" : w.status === "pending" ? "Waiting for Clio" : "Failed", tone[w.status] ?? "neutral"), h("span.muted", w.status === "active" ? `renews before ${when(w.expiresAt)} · last change ${when(w.lastEventAt)}` : w.lastError ?? "")),
              ),
            )
          : h("p.muted", "No live-update subscriptions yet."),
      ),
    });
  }

  function importCard() {
    const q = h("input", { type: "search", placeholder: "Client name or matter number", "aria-label": "Search Clio matters" });
    const results = h("div.esync-results");
    const find = button("Find in Clio", { icon: "search" });
    const search = () =>
      guarded(find, async () => {
        const list = await get(`/estate/sync/clio/matters?q=${encodeURIComponent(q.value.trim())}`);
        if (!list.length) return replace(results, emptyState({ icon: "search", title: "No Clio matters found", body: "Try part of the client's name or the matter number.", compact: true }));
        replace(
          results,
          h(
            "ul.esync-matters",
            list.map((m) => {
              const go = m.linkedTo
                ? h("a.btn.small", { href: `#/estate/${m.linkedTo}/sync` }, "Open client file")
                : button("Make client file", {
                    size: "sm",
                    onclick: (e) =>
                      guarded(e.currentTarget, async () => {
                        const hh = await post("/estate/sync/clio/import", { matterId: m.id });
                        toast(`Made client file "${hh.name}" from Clio`);
                        location.hash = `#/estate/${hh.id}/people`;
                      }),
                  });
              return h("li", h("div.cell-stack", h("strong", `${m.number} ${m.description}`), h("span.cell-sub", [m.client, m.practiceArea, m.status].filter(Boolean).join(" · "))), go);
            }),
          ),
        );
      });
    find.onclick = search;
    q.addEventListener("keydown", (e) => e.key === "Enter" && (e.preventDefault(), search()));
    return card({
      title: "Start a client file from a Clio matter",
      icon: "folder-input",
      subtitle: "The matter's client becomes client 1; its related contacts come over by their relationship (spouse, child, executor ...).",
      body: h("div", h("div.esync-search", q, find), results),
    });
  }

  // ---------------------------------------------------------------- WealthCounsel
  function wcCard(w) {
    let mode = w.mode;
    const modeBox = h("div.esync-form");
    const enabled = check("Turn on WealthCounsel sync", w.enabled);
    const auto = check("Send a client file automatically when the client submits the questionnaire", w.autoPush);
    const hook = h("input", { type: "url", value: w.zapierHookUrl, placeholder: "https://hooks.zapier.com/hooks/catch/...", "aria-label": "Zapier catch-hook URL" });
    const drawMode = () => {
      if (mode === "off") return replace(modeBox, h("p.muted", "WealthCounsel is not connected. The printable entry sheet on each client file still works."));
      if (mode === "api") {
        if (!w.apiConfigured)
          return replace(
            modeBox,
            callout({
              tone: "info",
              title: "WealthCounsel API credentials needed",
              body: "WealthCounsel gives API access to approved partners (email api.partnerships@wealthcounsel.com). With credentials, start Lawdesk with WC_CLIENT_ID and WC_CLIENT_SECRET. Until then, use Zapier.",
            }),
          );
        const oauth = button(w.apiConnected ? "Connect again" : "Connect with WealthCounsel", { icon: "external-link" });
        oauth.onclick = () =>
          guarded(oauth, async () => {
            const { url } = await post("/estate/sync/wealthcounsel/connect");
            location.href = url;
          });
        const user = h("input", { autocomplete: "off" });
        const pass = h("input", { type: "password", autocomplete: "new-password" });
        const signIn = button("Connect with this sign-in", { size: "sm" });
        signIn.onclick = () =>
          guarded(signIn, async () => {
            await post("/estate/sync/wealthcounsel/password", { username: user.value, password: pass.value });
            toast("Connected to WealthCounsel");
            await draw();
          });
        const disc = button("Disconnect", { variant: "ghost", size: "sm" });
        disc.onclick = () =>
          guarded(disc, async () => {
            await post("/estate/sync/wealthcounsel/disconnect");
            await draw();
          });
        return replace(
          modeBox,
          kv([
            ["Connection", w.apiConnected ? pill(`Connected since ${when(w.apiConnectedAt)}`, "success") : pill("Not connected", "warning")],
            ["Redirect address", h("code", w.redirectUri)],
          ]),
          h("div.esync-actions", oauth, w.apiConnected ? disc : null),
          h(
            "details.esync-details",
            h("summary", "Or connect with a member's own WealthCounsel sign-in"),
            h("p.muted", "For a member's own integration. The password is used once to get a token and is not stored."),
            h("div.esync-fields", field("WealthCounsel username", user), field("Password", pass)),
            signIn,
          ),
        );
      }
      const secrets = h("div");
      const newSecrets = button(w.hasZapierSecret ? "Make new secrets" : "Make secrets", { size: "sm", icon: "key" });
      newSecrets.onclick = () =>
        guarded(newSecrets, async () => {
          if (w.hasZapierSecret && !confirm("Make new secrets? The Zap will stop working until you paste the new ones into it.")) return;
          const r = await post("/estate/sync/wealthcounsel/secrets");
          w.hasZapierSecret = true;
          replace(
            secrets,
            callout({
              tone: "warning",
              title: "Copy these now. They are shown only once.",
              body: h("span", kv([["Signing secret (checks what Lawdesk sends)", h("code", r.signingSecret)], ["Inbound secret (send as the X-Lawdesk-Secret header)", h("code", r.inboundSecret)]])),
            }),
          );
        });
      return replace(
        modeBox,
        field("Zapier catch-hook URL", hook, { hint: "In Zapier: a Zap with \"Webhooks by Zapier: Catch Hook\", then WealthCounsel \"Find or create contact\" and \"Create matter\" steps." }),
        kv([
          ["Lawdesk's address for Zapier", h("code", `${location.origin}/api/estate/sync/wealthcounsel/zapier`)],
          ["Secrets", w.hasZapierSecret ? pill("Set", "success") : pill("Not made yet", "warning")],
        ]),
        h("p.muted", "For changes coming back: a second Zap with the WealthCounsel trigger \"New or updated contact\" (or matter) and a \"Webhooks by Zapier: POST\" action to the address above, with the header X-Lawdesk-Secret and the body {\"type\": \"contact\", \"data\": {...the contact's fields}}."),
        h("div.esync-actions", newSecrets),
        secrets,
      );
    };
    const seg = segmented(
      [
        { value: "off", label: "Off" },
        { value: "api", label: "WealthCounsel API" },
        { value: "zapier", label: "Zapier" },
      ],
      mode,
      (v) => {
        mode = v;
        drawMode();
      },
      { label: "How to reach WealthCounsel" },
    );
    drawMode();
    const save = button("Save WealthCounsel settings", { variant: "primary" });
    save.onclick = () =>
      guarded(save, async () => {
        await put("/estate/sync/settings/wealthcounsel", { mode, enabled: enabled.input.checked, autoPush: auto.input.checked, ...(mode === "zapier" ? { zapierHookUrl: hook.value.trim() } : {}) });
        toast("WealthCounsel settings saved");
        await draw();
      });
    const test = button("Test", { icon: "send" });
    test.onclick = () =>
      guarded(test, async () => {
        const r = await post("/estate/sync/wealthcounsel/test");
        toast(r.message);
      });
    return card({
      title: "WealthCounsel",
      icon: "file-text",
      subtitle: "WealthCounsel's API takes contacts and matters only. Everything else is on each client file's printable entry sheet.",
      actions: h("div.esync-actions", w.mode !== "off" ? test : null),
      body: h("div.esync-form", h("div.esync-mode", h("span.field-label", "How to reach WealthCounsel"), seg), modeBox, h("div.esync-checks", enabled.node, auto.node), h("div.form-actions", save)),
    });
  }

  await draw();
  return page;
}
