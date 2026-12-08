// Printable pages served as complete HTML documents: the household Inventory (print to PDF, or
// download as CSV), the Emergency Card, and the public page a card's QR code opens.
// Every value from the database goes through esc().

import { escapeHtml as esc } from "../../documents/text.ts";
import { toCsv } from "../../clio_import/csv.ts";
import { fullName } from "../store.ts";
import { qrSvg } from "./qr.ts";

export const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

export function htmlResponse(html: string, opts: { download?: string } = {}) {
  const headers: Record<string, string> = { "Content-Security-Policy": PAGE_CSP, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
  if (opts.download) headers["Content-Disposition"] = `attachment; filename="${opts.download.replace(/[^\w .-]/g, "")}"`;
  return { __raw: true as const, contentType: "text/html; charset=utf-8", headers, body: Buffer.from(html, "utf8") };
}
export function csvResponse(csv: string, filename: string) {
  return {
    __raw: true as const,
    contentType: "text/csv; charset=utf-8",
    headers: { "Content-Disposition": `attachment; filename="${filename.replace(/[^\w .-]/g, "")}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    body: Buffer.from("﻿" + csv, "utf8"), // BOM so Excel reads UTF-8
  };
}

const LABEL: Record<string, string> = {
  bank: "Bank account", investment: "Investment account", retirement: "Retirement account", real_estate: "Real estate", business: "Business interest", life_insurance: "Life insurance", annuity: "Annuity", vehicle: "Vehicle", crypto: "Cryptocurrency", intellectual_property: "Intellectual property", receivable: "Money owed to them", personal_property: "Personal property", other: "Other",
  individual: "Individually owned", joint_survivorship: "Joint with right of survivorship", tenants_in_common: "Tenants in common", trust: "Owned by trust", pod_tod: "Payable/transfer on death", beneficiary_designation: "Beneficiary designation",
  mortgage: "Mortgage", heloc: "Home equity line", auto_loan: "Auto loan", credit_card: "Credit card", student_loan: "Student loan", personal_loan: "Personal loan", medical: "Medical", tax: "Taxes owed",
  email: "Email", social_media: "Social media", cloud_storage: "Cloud storage", photos: "Photos", financial: "Online financial", crypto_wallet: "Crypto wallet or exchange", shopping: "Shopping", subscriptions: "Subscriptions", domains_websites: "Domains and websites", gaming: "Gaming", loyalty_rewards: "Loyalty and rewards", devices: "Devices", password_manager: "Password manager", business_accounts: "Business accounts", health: "Health portals",
  close: "Close the account", memorialize: "Memorialize", transfer: "Transfer to someone", archive_then_close: "Download a copy, then close", keep_active: "Keep active", fiduciary_decides: "Fiduciary decides",
  executor: "Executor", trustee: "Trustee", guardian_minor: "Guardian of minor children", conservator_minor: "Conservator for minor children", financial_agent: "Financial agent (POA)", healthcare_agent: "Health care agent", digital_executor: "Digital executor", pet_caretaker: "Pet caretaker",
  client: "Client", spouse: "Spouse / co-client", child: "Child", grandchild: "Grandchild", parent: "Parent", sibling: "Sibling", beneficiary: "Beneficiary", fiduciary: "Fiduciary", charity: "Charity", advisor: "Advisor",
  never: "Kept by the firm", now: "Available now", incapacity: "On incapacity", death: "On death",
};
const VAULT_KIND_LABEL: Record<string, string> = {
  will: "Will", trust: "Trust", financial_poa: "Financial power of attorney", healthcare_poa: "Health care power of attorney", living_will: "Living will", dnr: "DNR / TPOPP", deed: "Deed", insurance_policy: "Insurance policy", statement: "Account statement", beneficiary_form: "Beneficiary form", tax_return: "Tax return", id_document: "ID document", funeral_wishes: "Funeral wishes", letter_of_instruction: "Letter of instruction", other: "Other",
};
const VK = (k: any) => VAULT_KIND_LABEL[k] ?? L(k);
const L = (k: any) => (k == null ? "" : LABEL[k] ?? String(k).replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()));
const money = (c: any) => (c == null ? "" : (Number(c) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" }));
const NON_PROBATE = ["joint_survivorship", "pod_tod", "beneficiary_designation", "trust"];
const passes = (a: any) => (NON_PROBATE.includes(a.ownership) || (a.designations ?? []).length ? "Outside probate" : "Through will / probate");

/** The Inventory as rows: one table for everything, with a Section column. */
export function inventoryRows(b: any): unknown[][] {
  const name = (id: any) => fullName(b.people.find((p: any) => p.id === id));
  const rows: unknown[][] = [["Section", "Kind", "Description", "Institution / service", "Account (last 4)", "Owner", "Title / ownership", "Passes", "Value or balance", "As of", "Beneficiaries / instructions", "Source", "Notes"]];
  for (const a of b.assets)
    rows.push(["Asset", L(a.category), a.description, a.institution ?? "", a.accountLast4 ?? "", [name(a.ownerPersonId), a.jointOwnerPersonId ? name(a.jointOwnerPersonId) : ""].filter(Boolean).join(" & "), L(a.ownership), passes(a), a.valueCents == null ? "" : (a.valueCents / 100).toFixed(2), a.valueAsOf ?? "", [a.titleNotes, a.faceAmountCents ? `Face amount ${money(a.faceAmountCents)}` : "", a.parcelId ? `Parcel ${a.parcelId}` : "", a.legalDescription ? `Legal description: ${a.legalDescription}` : ""].filter(Boolean).join("; "), L(a.source), a.notes ?? ""]);
  for (const d of b.debts) rows.push(["Debt", L(d.kind), d.creditor, d.creditor, d.accountLast4 ?? "", d.joint ? "Joint" : name(d.ownerPersonId), "", "", d.balanceCents == null ? "" : (-d.balanceCents / 100).toFixed(2), d.balanceAsOf ?? "", "", L(d.source), d.notes ?? ""]);
  for (const d of b.digital) rows.push(["Digital asset", L(d.category), d.service, d.url ?? "", "", name(d.ownerPersonId), "", "", "", "", [L(d.instruction), d.recipientPersonId ? `to ${name(d.recipientPersonId)}` : "", d.allowContentDisclosure ? "may disclose content" : "catalogue only"].filter(Boolean).join(", "), L(d.source), d.notes ?? ""]);
  for (const p of b.people) {
    const roles = b.fiduciaries.filter((f: any) => f.personId === p.id).map((f: any) => `${L(f.role)} for ${b.people.find((x: any) => x.id === f.forPersonId)?.firstName ?? ""}${f.rank > 1 ? ` (alternate ${f.rank - 1})` : ""}`);
    rows.push(["Person", L(p.role), fullName(p), p.organization ?? "", "", "", "", "", "", p.dob ?? "", [p.relationship, ...roles].filter(Boolean).join("; "), "", [p.phone, p.email].filter(Boolean).join(" · ")]);
  }
  for (const v of b.vault) rows.push(["Vault document", VK(v.kind), v.title, "", "", name(v.ownerPersonId), "", "", "", "", `${L(v.releaseOn)}${(v.releaseTo ?? []).length ? ` to ${(v.releaseTo ?? []).map((id: number) => name(id)).join(", ")}` : ""}`, "", v.originalLocation ? `Original: ${v.originalLocation}` : ""]);
  return rows;
}

export const inventoryCsv = (b: any) => toCsv(inventoryRows(b));

const BASE_CSS = `
*{box-sizing:border-box} body{font:13px/1.45 -apple-system,"Segoe UI",Inter,Arial,sans-serif;color:#1f1d1a;margin:0;background:#f6f4f0}
main{max-width:1000px;margin:0 auto;padding:32px;background:#fff}
h1{font-size:22px;margin:0 0 4px} h2{font-size:15px;margin:28px 0 8px;padding-bottom:4px;border-bottom:2px solid #1d2d50;color:#1d2d50}
.muted{color:#6b665e} table{width:100%;border-collapse:collapse;font-size:12px} th,td{text-align:left;padding:5px 6px;border-bottom:1px solid #e4e0d8;vertical-align:top}
th{font-weight:600;background:#f3f1ec} td.n,th.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.totals{display:flex;gap:24px;flex-wrap:wrap;margin:16px 0} .totals div{border:1px solid #e4e0d8;border-radius:8px;padding:8px 12px} .totals b{display:block;font-size:16px}
.note{background:#fff7e0;border:1px solid #f0d98a;border-radius:8px;padding:8px 12px;margin:12px 0}
@media print{body{background:#fff} main{padding:0;max-width:none} .noprint{display:none} h2{break-after:avoid} tr{break-inside:avoid}}
`;

export function inventoryHtml(b: any, opts: { firm: { name: string; address: string }; today: string; preparedBy?: string | null }) {
  const h = b.household;
  const name = (id: any) => esc(fullName(b.people.find((p: any) => p.id === id)));
  const sum = (xs: any[], k: string) => xs.reduce((s, x) => s + (x[k] || 0), 0);
  const total = sum(b.assets, "valueCents");
  const probate = sum(b.assets.filter((a: any) => passes(a) !== "Outside probate"), "valueCents");
  const owed = sum(b.debts, "balanceCents");
  const assetRows = b.assets
    .map(
      (a: any) =>
        `<tr><td>${esc(L(a.category))}</td><td>${esc(a.description)}${a.institution ? `<div class="muted">${esc(a.institution)}${a.accountLast4 ? ` ••${esc(a.accountLast4)}` : ""}</div>` : ""}${a.legalDescription ? `<div class="muted">${esc(a.legalDescription)}</div>` : ""}${a.parcelId ? `<div class="muted">Parcel ${esc(a.parcelId)}</div>` : ""}</td><td>${name(a.ownerPersonId)}${a.jointOwnerPersonId ? ` &amp; ${name(a.jointOwnerPersonId)}` : ""}</td><td>${esc(L(a.ownership))}${a.titleNotes ? `<div class="muted">${esc(a.titleNotes)}</div>` : ""}</td><td>${esc(passes(a))}</td><td class="n">${esc(money(a.valueCents))}${a.faceAmountCents ? `<div class="muted">Face ${esc(money(a.faceAmountCents))}</div>` : ""}</td></tr>`,
    )
    .join("");
  const debtRows = b.debts.map((d: any) => `<tr><td>${esc(L(d.kind))}</td><td>${esc(d.creditor)}${d.accountLast4 ? ` <span class="muted">••${esc(d.accountLast4)}</span>` : ""}</td><td>${d.joint ? "Joint" : name(d.ownerPersonId)}</td><td class="n">${esc(money(d.balanceCents))}</td></tr>`).join("");
  const digRows = b.digital.map((d: any) => `<tr><td>${esc(L(d.category))}</td><td>${esc(d.service)}${d.username ? `<div class="muted">${esc(d.username)}</div>` : ""}</td><td>${name(d.ownerPersonId)}</td><td>${esc(L(d.instruction))}${d.recipientPersonId ? ` to ${name(d.recipientPersonId)}` : ""}</td><td>${d.allowContentDisclosure ? "May disclose content" : "Catalogue only"}</td></tr>`).join("");
  const peopleRows = b.people
    .map((p: any) => {
      const roles = b.fiduciaries.filter((f: any) => f.personId === p.id).map((f: any) => `${L(f.role)} for ${esc(b.people.find((x: any) => x.id === f.forPersonId)?.firstName ?? "")}${f.rank > 1 ? ` (alternate)` : ""}`);
      return `<tr><td>${esc(fullName(p))}</td><td>${esc(L(p.role))}${p.relationship ? `<div class="muted">${esc(p.relationship)}</div>` : ""}</td><td>${roles.join("<br>") || ""}</td><td>${esc([p.phone, p.email].filter(Boolean).join(" · "))}</td></tr>`;
    })
    .join("");
  const vaultRows = b.vault.map((v: any) => `<tr><td>${esc(v.title)}</td><td>${esc(VK(v.kind))}</td><td>${esc(v.originalLocation ?? "")}</td><td>${esc(L(v.releaseOn))}</td></tr>`).join("");
  const empty = (cols: number) => `<tr><td colspan="${cols}" class="muted">None recorded.</td></tr>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Inventory: ${esc(h.name)}</title><style>${BASE_CSS}</style></head><body><main>
<p class="noprint note">To save as PDF, use your browser's Print command (Ctrl+P or ⌘P) and choose "Save as PDF".</p>
<p class="muted">${esc(opts.firm.name)}${opts.firm.address ? ` · ${esc(opts.firm.address)}` : ""}</p>
<h1>Inventory: ${esc(h.name)}</h1>
<p class="muted">Prepared ${esc(opts.today)}${opts.preparedBy ? ` by ${esc(opts.preparedBy)}` : ""}. Confidential: attorney-client communication. Values are as reported, not appraisals. Account numbers show the last four digits only; no passwords are included.</p>
<div class="totals"><div>Total assets<b>${esc(money(total))}</b></div><div>Would pass through probate<b>${esc(money(probate))}</b></div><div>Debts<b>${esc(money(owed))}</b></div><div>Net<b>${esc(money(total - owed))}</b></div></div>
<h2>Assets</h2><table><thead><tr><th>Kind</th><th>Description</th><th>Owner</th><th>Title</th><th>Passes</th><th class="n">Value</th></tr></thead><tbody>${assetRows || empty(6)}</tbody></table>
<h2>Debts</h2><table><thead><tr><th>Kind</th><th>Owed to</th><th>Whose</th><th class="n">Balance</th></tr></thead><tbody>${debtRows || empty(4)}</tbody></table>
<h2>Digital assets</h2><table><thead><tr><th>Kind</th><th>Service</th><th>Holder</th><th>After death</th><th>Content</th></tr></thead><tbody>${digRows || empty(5)}</tbody></table>
<h2>People and fiduciaries</h2><table><thead><tr><th>Name</th><th>Role</th><th>Serves as</th><th>Contact</th></tr></thead><tbody>${peopleRows || empty(4)}</tbody></table>
<h2>Important documents</h2><table><thead><tr><th>Document</th><th>Kind</th><th>Original kept at</th><th>Released</th></tr></thead><tbody>${vaultRows || empty(4)}</tbody></table>
</main></body></html>`;
}

const CARD_CSS = `
*{box-sizing:border-box} body{font:12px/1.35 -apple-system,"Segoe UI",Inter,Arial,sans-serif;color:#111;margin:0;background:#f6f4f0}
main{max-width:8in;margin:0 auto;padding:24px;background:#fff}
.sheet{display:flex;gap:.25in;flex-wrap:wrap}
.card{width:3.375in;height:2.125in;border:1px dashed #888;border-radius:.12in;padding:.12in .14in;position:relative;overflow:hidden;page-break-inside:avoid}
.card h1{font-size:11px;letter-spacing:.08em;margin:0 0 4px;color:#b3261e;text-transform:uppercase}
.card .name{font-size:14px;font-weight:700;margin-bottom:4px}
.card .lbl{font-size:8.5px;text-transform:uppercase;color:#555;letter-spacing:.04em;margin-top:4px}
.card .v{font-size:11px} .card .small{font-size:8.5px;color:#444}
.card svg{position:absolute;right:.1in;bottom:.1in;width:.95in;height:.95in}
.front .body{max-width:2.2in}
.note{background:#fff7e0;border:1px solid #f0d98a;border-radius:8px;padding:8px 12px;margin:0 0 16px}
@media print{body{background:#fff} main{padding:0} .noprint{display:none}}
`;

export function cardHtml(facts: any, url: string) {
  const agents = facts.healthcareAgents as any[];
  const first = agents[0];
  const alt = agents[1];
  const docs = (facts.documents as any[]).slice(0, 3);
  const front = `<div class="card front"><h1>Emergency information</h1><div class="body"><div class="name">${esc(facts.name)}</div>
<div class="lbl">Health care agent</div><div class="v">${first ? `${esc(first.name)}${first.phone ? ` · ${esc(first.phone)}` : ""}` : "Not named yet"}</div>
${alt ? `<div class="lbl">Alternate</div><div class="v">${esc(alt.name)}${alt.phone ? ` · ${esc(alt.phone)}` : ""}</div>` : ""}
<div class="small" style="margin-top:6px">Scan the code for my health care documents and contacts.</div></div>${qrSvg(url, 92)}</div>`;
  const back = `<div class="card back"><h1>My documents</h1>
${docs.length ? docs.map((d) => `<div class="lbl">${esc(d.title)}</div><div class="v">${esc(d.location)}</div>`).join("") : `<div class="v">Ask my law firm.</div>`}
<div class="lbl">Law firm</div><div class="v">${esc(facts.firm.name)}</div>${facts.firm.address ? `<div class="small">${esc(facts.firm.address)}</div>` : ""}
<div class="small" style="position:absolute;bottom:.1in">Issued ${esc(facts.issuedOn ?? "")}. If found, please contact the law firm.</div></div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Emergency card: ${esc(facts.name)}</title><style>${CARD_CSS}</style></head><body><main>
<p class="noprint note">Print on card stock at 100% scale (no "fit to page"), cut along the dashed lines, and fold or laminate front to back. The QR code opens a page on the firm's server with the information shown below it; anyone holding the card can open it. Issue a new card to stop an old one working.</p>
<div class="sheet">${front}${back}</div>
<p class="noprint muted" style="margin-top:18px;font-size:11px">QR code opens: ${esc(url)}</p>
</main></body></html>`;
}

export function publicCardHtml(facts: any | null) {
  const css = `body{font:16px/1.5 -apple-system,"Segoe UI",Inter,Arial,sans-serif;margin:0;background:#f6f4f0;color:#1f1d1a}main{max-width:560px;margin:0 auto;padding:20px}
.box{background:#fff;border-radius:12px;padding:18px 20px;margin:12px 0;box-shadow:0 1px 3px rgba(0,0,0,.08)}h1{font-size:20px;margin:0 0 2px}h2{font-size:13px;text-transform:uppercase;letter-spacing:.05em;color:#b3261e;margin:0 0 8px}
.p{margin:6px 0}.muted{color:#6b665e;font-size:14px}a{color:#1d4ed8}`;
  if (!facts)
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Emergency card</title><style>${css}</style></head><body><main><div class="box"><h1>This card is no longer active</h1><p class="muted">The law firm has issued a newer card or stopped this one. Please contact the person's family or law firm.</p></div></main></body></html>`;
  const person = (p: any) => `<div class="p"><b>${esc(p.name)}</b>${p.relationship ? ` <span class="muted">(${esc(p.relationship)})</span>` : ""}${p.phone ? `<br><a href="tel:${esc(String(p.phone).replace(/[^\d+]/g, ""))}">${esc(p.phone)}</a>` : ""}${p.email ? `<br><span class="muted">${esc(p.email)}</span>` : ""}</div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Emergency information: ${esc(facts.name)}</title><style>${css}</style></head><body><main>
<div class="box"><h2>Emergency information</h2><h1>${esc(facts.name)}</h1>${facts.organDonor === "yes" || facts.organDonor === true ? `<p class="muted">Wishes to be an organ donor.</p>` : ""}</div>
<div class="box"><h2>Health care agent</h2>${facts.healthcareAgents.length ? facts.healthcareAgents.map((a: any, i: number) => `${i ? `<div class="muted">Alternate</div>` : ""}${person(a)}`).join("") : `<p class="muted">None named.</p>`}</div>
${facts.contacts.length ? `<div class="box"><h2>Family contact</h2>${facts.contacts.map(person).join("")}</div>` : ""}
<div class="box"><h2>Where my documents are</h2>${facts.documents.length ? facts.documents.map((d: any) => `<div class="p"><b>${esc(d.title)}</b><br><span class="muted">${esc(d.location)}</span></div>`).join("") : `<p class="muted">Ask my law firm.</p>`}</div>
${facts.medicalNotes ? `<div class="box"><h2>Medical notes</h2><p>${esc(facts.medicalNotes)}</p></div>` : ""}
<div class="box"><h2>Law firm</h2><div class="p"><b>${esc(facts.firm.name)}</b>${facts.firm.address ? `<br><span class="muted">${esc(facts.firm.address)}</span>` : ""}</div><p class="muted">Card issued ${esc(facts.issuedOn ?? "")}. Copies of the documents themselves are released by the law firm to the people the client chose.</p></div>
</main></body></html>`;
}
