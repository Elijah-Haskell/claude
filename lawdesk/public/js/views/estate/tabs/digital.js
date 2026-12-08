// "Digital assets" tab: online accounts with RUFADAA instructions (K.S.A. 58-4801 et seq.).

import { h, toast } from "../../../dom.js";
import { post } from "../../../api.js";
import { card, pill, callout, iconButton } from "../../../ui/components.js";
import { registerTab } from "../registry.js";
import { recordEditor, label, options, fullName } from "../shared.js";

registerTab({
  id: "digital",
  label: "Digital assets",
  icon: "globe",
  order: 30,
  count: (b) => b.digital.length,
  render: async (ctx) => {
    const { hid, bundle: b, options: o } = ctx;
    const people = b.people;
    const name = (id) => fullName(people.find((p) => p.id === id));
    const reveal = async (d) => {
      const r = await post(`/estate/households/${hid}/digital/${d.id}/reveal`, { field: "secret" });
      toast([`${d.service}`, r.value || "(nothing stored)"], { ms: 15000, icon: "key" });
    };
    return h(
      "div.estate-stack",
      o.canStoreSecrets ? null : callout({ tone: "warning", title: "Passwords can't be stored yet", body: "Set ESTATE_DATA_KEY on the server to store passwords and recovery phrases encrypted." }),
      card({
        title: "Online accounts",
        subtitle: "What should happen to each account, and whether the fiduciary may see its contents (Kansas RUFADAA, K.S.A. 58-4801 et seq.)",
        icon: "globe",
        flush: true,
        body: recordEditor({
          hid,
          entity: "digital",
          noun: ["account", "accounts"],
          rows: b.digital,
          ctx: { people },
          onChange: ctx.reload,
          defaults: { category: "email", instruction: "fiduciary_decides", ownerPersonId: people[0]?.id },
          defs: [
            { key: "category", label: "Kind", type: "select", options: options(o.digitalCategories), required: true },
            { key: "service", label: "Service", required: true, hint: "Gmail, Facebook, Coinbase…" },
            { key: "url", label: "Web address" },
            { key: "username", label: "Username or email" },
            { key: "secret", label: "Password or recovery phrase", type: "secret", hasKey: "hasSecret", hint: "Optional. Stored encrypted; every view is logged." },
            { key: "ownerPersonId", label: "Account holder", type: "person" },
            { key: "instruction", label: "After death", type: "select", options: options(o.digitalInstructions) },
            { key: "recipientPersonId", label: "Give it to", type: "person" },
            { key: "allowContentDisclosure", label: "The fiduciary may read the contents (emails, messages)", type: "bool", wide: true },
            { key: "onlineToolUsed", label: "The service's own legacy tool is set up (e.g. Google Inactive Account Manager)", type: "bool", wide: true },
            { key: "notes", label: "Notes", type: "textarea" },
          ],
          columns: [
            { key: "svc", label: "Service", render: (d) => h("span", d.service, d.username ? h("span.muted", ` · ${d.username}`) : null), sort: (d) => d.service },
            { key: "cat", label: "Kind", render: (d) => label(d.category), sort: (d) => d.category },
            { key: "who", label: "Holder", render: (d) => name(d.ownerPersonId) },
            { key: "ins", label: "After death", render: (d) => label(d.instruction) },
            { key: "content", label: "Content", render: (d) => (d.allowContentDisclosure ? pill("May disclose", "success") : pill("Catalogue only", "neutral")) },
            { key: "sec", label: "", render: (d) => (d.hasSecret ? iconButton("key", "Show stored password", { size: "sm", onclick: () => reveal(d) }) : "") },
          ],
        }),
      }),
    );
  },
});
