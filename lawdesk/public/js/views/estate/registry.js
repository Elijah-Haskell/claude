// Tabs on a client file's page register themselves here, so each area of the estate suite
// keeps its screen in its own file (views/estate/tabs/<id>.js).
//
//   registerTab({ id, label, icon, order, render: async (ctx) => Node, count?: (bundle) => n })
//   ctx: { hid, bundle, options, reload: () => Promise<void> (reloads bundle and redraws) }

export const TABS = [];
export function registerTab(t) {
  const i = TABS.findIndex((x) => x.id === t.id);
  if (i >= 0) TABS.splice(i, 1);
  TABS.push(t);
  TABS.sort((a, b) => a.order - b.order);
}
