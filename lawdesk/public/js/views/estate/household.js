// One client file: header (names, status, actions) and the tabs registered in registry.js.
// Route: #/estate/:hid and #/estate/:hid/:tab

import { h, replace, select, toast } from "../../dom.js";
import { get, patch } from "../../api.js";
import { pageHeader, tabs as tabBar, loadingBlock, callout } from "../../ui/components.js";
import { estateStyles, label, options as opts } from "./shared.js";
import { statusPill } from "./list.js";
import { TABS } from "./registry.js";
import "./tabs/overview.js";
import "./tabs/people.js";
import "./tabs/assets.js";
import "./tabs/digital.js";
import "./tabs/questionnaire.js";
import "./tabs/vault.js";
import "./tabs/import.js";
import "./tabs/drafting.js";
import "./tabs/administration.js";
import "./tabs/timeline.js";
import "./tabs/sync.js";

let optionsCache = null;

export async function householdView([hidStr, tabId]) {
  estateStyles();
  const hid = Number(hidStr);
  optionsCache ??= await get("/estate/options");
  let bundle = await get(`/estate/households/${hid}`);
  let current = TABS.some((t) => t.id === tabId) ? tabId : "overview";
  const panel = h("div.estate-panel", { role: "tabpanel" });
  const headSlot = h("div");

  const ctx = {
    hid,
    get bundle() {
      return bundle;
    },
    options: optionsCache,
    reload: async () => {
      bundle = await get(`/estate/households/${hid}`);
      drawHead();
      await drawPanel();
    },
    go: (id) => (location.hash = `#/estate/${hid}/${id}`),
  };

  function drawHead() {
    const hh = bundle.household;
    const statusSel = select(opts(optionsCache.statuses), hh.status, {
      "aria-label": "Status",
      onchange: async (e) => {
        await patch(`/estate/households/${hid}`, { status: e.target.value });
        toast(`Status: ${label(e.target.value)}`);
        await ctx.reload();
      },
    });
    const deceased = bundle.people.filter((p) => p.deceasedOn && (p.role === "client" || p.role === "spouse"));
    replace(
      headSlot,
      pageHeader({
        title: hh.name,
        breadcrumbs: [{ label: "Estate planning", href: "#/estate" }, { label: hh.name }],
        meta: [statusPill(hh.status), hh.county ? h("span.muted", `${hh.county} County, Kansas`) : null, hh.matterName ? h("a", { href: `#/matters/${hh.matterId}` }, hh.matterName) : null],
        actions: [statusSel],
      }),
      deceased.length
        ? callout({ tone: "danger", title: `${deceased.map((p) => p.firstName).join(" and ")} died`, body: "The administration timeline shows what has to happen and by when.", action: h("a.btn.small", { href: `#/estate/${hid}/timeline` }, "Open timeline") })
        : null,
    );
  }

  async function drawPanel() {
    const t = TABS.find((x) => x.id === current);
    replace(panel, loadingBlock());
    panel.setAttribute("aria-labelledby", `tab-${t.id}`);
    panel.id = `tab-panel-${t.id}`;
    try {
      replace(panel, await t.render(ctx));
    } catch (x) {
      replace(panel, callout({ tone: "danger", title: "Couldn't load this tab", body: x.message }));
    }
  }

  const bar = tabBar(
    TABS.map((t) => ({ id: t.id, label: t.label, icon: t.icon, count: t.count ? t.count(bundle) : null })),
    current,
    (id) => {
      current = id;
      history.replaceState(null, "", `#/estate/${hid}/${id}`);
      drawPanel();
    },
    { label: "Client file sections" },
  );
  drawHead();
  await drawPanel();
  return h("div.page.estate-page", headSlot, h("div.estate-tabs", bar), panel);
}
