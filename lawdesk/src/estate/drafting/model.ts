// Turns a client file (Estate.bundle) into the model the templates read: one client's plan with
// people already named, fiduciaries in order, gifts sorted by kind and real estate with its county.
// Pure: no database access, so the templates and validators can be tested on plain objects.

import { kansasCounty, type Pronoun } from "./engine.ts";

export interface PersonM {
  id: number;
  name: string;
  first: string;
  role: string;
  relationship: string;
  dob: string | null;
  age: number | null;
  minor: boolean;
  specialNeeds: boolean;
  isOrg: boolean;
  address: string;
  pronoun?: Pronoun;
}

export interface GiftM {
  id: number;
  kind: string;
  to: PersonM | null;
  description: string;
  assetId: number | null;
  amountCents: number | null;
  pct: number | null;
  perStirpes: boolean;
  conditions: string;
  /** Age at which a trust share for this beneficiary ends (from "age 25" in conditions, else the default). */
  trustAge: number;
  trustAgeFromConditions: boolean;
}

export interface AssetM {
  id: number;
  category: string;
  description: string;
  institution: string;
  last4: string;
  ownership: string;
  ownerId: number | null;
  jointOwnerId: number | null;
  valueCents: number | null;
  dodValueCents: number | null;
  county: string | null;
  kansasCounty: string | null;
  state: string;
  address: string;
  legalDescription: string;
  parcelId: string;
  isHomestead: boolean;
  titleNotes: string;
  designations: { personId?: number; name?: string; kind?: string; pct?: number }[];
  notes: string;
}

export interface Options {
  /** will: "standard" or "pour_over" (residue to the revocable trust). */
  willKind?: "standard" | "pour_over";
  /** Financial POA: "immediate" (KJC paragraph 3) or "springing" (on disability). */
  poaEffective?: "immediate" | "springing";
  /** Default age at which a trust share for a young beneficiary ends. */
  trustAge?: number;
  /** Ask the court for no bond and for simplified administration. */
  requestNoBond?: boolean;
  requestSimplified?: boolean;
  /** Survivorship period in days for beneficiaries. */
  survivalDays?: number;
}

export const DEFAULT_OPTIONS: Required<Options> = { willKind: "standard", poaEffective: "immediate", trustAge: 25, requestNoBond: true, requestSimplified: true, survivalDays: 30 };

const ageOn = (dob: string | null, today: string) => {
  if (!dob) return null;
  const [y, m, d] = dob.split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
};

export const fullName = (p: any) => (p ? [p.firstName, p.middleName, p.lastName, p.suffix].filter(Boolean).join(" ") || p.organization || "" : "");

export const addressLine = (a: any) => {
  if (!a || typeof a !== "object") return "";
  const cityLine = [a.city, [a.state, a.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [a.line1, a.line2, cityLine].filter(Boolean).join(", ");
};

export function buildModel(bundle: any, forPersonId: number, today: string, options: Options = {}) {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const answers = bundle.answers ?? {};
  const peopleRaw: any[] = bundle.people ?? [];
  const toP = (p: any): PersonM => {
    const age = ageOn(p.dob ?? null, today);
    const pr = answers[`pronouns@${p.id}`];
    return {
      id: p.id,
      name: fullName(p),
      first: p.preferredName || p.firstName || p.organization || "",
      role: p.role,
      relationship: p.relationship || "",
      dob: p.dob ?? null,
      age,
      minor: age != null && age < 18,
      specialNeeds: !!p.specialNeeds,
      isOrg: !p.firstName && !p.lastName && !!p.organization,
      address: addressLine(p.address),
      ...(pr === "he" || pr === "she" || pr === "they" ? { pronoun: pr as Pronoun } : {}),
    };
  };
  const people = peopleRaw.map(toP);
  const byId = new Map(people.map((p) => [p.id, p]));
  const rawClient = peopleRaw.find((p) => p.id === forPersonId);
  if (!rawClient || !["client", "spouse"].includes(rawClient.role)) throw new Error("Drafts are made for one of the clients in the file");
  const client = byId.get(forPersonId)!;
  const otherRaw = peopleRaw.find((p) => (p.role === "client" || p.role === "spouse") && p.id !== forPersonId);
  const married = rawClient.maritalStatus === "married";
  const spouse = married && otherRaw ? byId.get(otherRaw.id)! : null;
  const clientSlot = rawClient.position === 0 ? "client1" : "client2";
  const mine = (p: any) => p.relatedTo === "both" || p.relatedTo === clientSlot || p.relatedTo == null;
  const children = peopleRaw.filter((p) => p.role === "child" && mine(p) && !p.deceasedOn).map(toP);

  const fid = (role: string) =>
    (bundle.fiduciaries ?? [])
      .filter((f: any) => f.forPersonId === forPersonId && f.role === role)
      .sort((a: any, b: any) => a.rank - b.rank || a.id - b.id)
      .map((f: any) => byId.get(f.personId))
      .filter(Boolean) as PersonM[];

  const trustAgeOf = (conditions: string) => {
    const m = /age\s*(?:of\s*)?(\d{2})/i.exec(conditions || "");
    return m ? { trustAge: Number(m[1]), trustAgeFromConditions: true } : { trustAge: opts.trustAge, trustAgeFromConditions: false };
  };
  const gifts: GiftM[] = (bundle.gifts ?? [])
    .filter((g: any) => g.forPersonId === forPersonId)
    .sort((a: any, b: any) => a.position - b.position || a.id - b.id)
    .map((g: any) => ({
      id: g.id,
      kind: g.kind,
      to: g.beneficiaryPersonId ? (byId.get(g.beneficiaryPersonId) ?? null) : null,
      description: g.description || "",
      assetId: g.assetId ?? null,
      amountCents: g.amountCents ?? null,
      pct: g.sharePct ?? null,
      perStirpes: !!g.perStirpes,
      conditions: g.conditions || "",
      ...trustAgeOf(g.conditions || ""),
    }));

  const assets: AssetM[] = (bundle.assets ?? []).map((a: any) => {
    const addr = a.address && typeof a.address === "object" ? a.address : {};
    const state = String(addr.state || (a.county && !kansasCounty(a.county) ? "" : "KS") || "").toUpperCase();
    return {
      id: a.id,
      category: a.category,
      description: a.description,
      institution: a.institution || "",
      last4: a.accountLast4 || "",
      ownership: a.ownership,
      ownerId: a.ownerPersonId ?? null,
      jointOwnerId: a.jointOwnerPersonId ?? null,
      valueCents: a.valueCents ?? null,
      dodValueCents: a.dodValueCents ?? null,
      county: a.county || addr.county || null,
      kansasCounty: kansasCounty(a.county || addr.county),
      state: state === "KANSAS" ? "KS" : state,
      address: addressLine(addr),
      legalDescription: a.legalDescription || "",
      parcelId: a.parcelId || "",
      isHomestead: !!a.isHomestead,
      titleNotes: a.titleNotes || "",
      designations: Array.isArray(a.designations) ? a.designations : [],
      notes: a.notes || "",
    };
  });
  const myAssets = assets.filter((a) => a.ownerId === forPersonId || a.jointOwnerId === forPersonId);
  const realEstate = myAssets.filter((a) => a.category === "real_estate");
  const digital = (bundle.digital ?? []).filter((d: any) => d.ownerPersonId === forPersonId).map((d: any) => ({ ...d, recipient: d.recipientPersonId ? byId.get(d.recipientPersonId) : null }));

  const residuary = gifts.filter((g) => g.kind === "residuary");
  const contingent = gifts.filter((g) => g.kind === "contingent_residuary");
  const firstResiduaryTo = residuary.map((g) => g.to).filter(Boolean) as PersonM[];
  const youngBeneficiaries = gifts.filter((g) => g.to && !g.to.isOrg && ((g.to.age != null && g.to.age < g.trustAge) || g.trustAgeFromConditions));
  const hh = bundle.household ?? {};
  const executors = fid("executor");
  const trustees = fid("trustee");

  return {
    today,
    household: { name: hh.name ?? "", county: hh.county ?? null, kansasCounty: kansasCounty(hh.county), ownerName: hh.ownerName ?? "" },
    options: opts,
    client,
    clientCounty: kansasCounty(rawClient.address?.county) ?? kansasCounty(hh.county),
    clientCity: rawClient.address?.city ?? "",
    clientState: rawClient.address?.state ?? "",
    clientRaw: rawClient,
    married,
    marriageDate: rawClient.marriageDate ?? null,
    hasPrenup: !!rawClient.hasPrenup,
    spouse,
    people,
    personById: (id: number | null | undefined) => (id == null ? null : (byId.get(id) ?? null)),
    children,
    minorChildren: children.filter((c) => c.minor),
    executors,
    trustees: trustees.length ? trustees : [],
    trusteesFallback: !trustees.length,
    guardians: fid("guardian_minor"),
    conservators: fid("conservator_minor"),
    finAgents: fid("financial_agent"),
    hcAgents: fid("healthcare_agent"),
    digitalFiduciaries: fid("digital_executor"),
    gifts,
    specific: gifts.filter((g) => g.kind === "specific"),
    cash: gifts.filter((g) => g.kind === "cash"),
    residuary,
    contingent,
    firstResiduaryTo,
    youngBeneficiaries,
    specialNeedsBeneficiaries: [...new Map(gifts.filter((g) => g.to?.specialNeeds).map((g) => [g.to!.id, g.to!])).values()],
    assets,
    myAssets,
    realEstate,
    kansasRealEstate: realEstate.filter((a) => a.state === "KS" || (!a.state && a.kansasCounty)),
    digital,
    contentConsent: digital.some((d: any) => d.allowContentDisclosure),
    onlineTools: digital.filter((d: any) => d.onlineToolUsed),
    answers,
    debts: (bundle.debts ?? []).filter((d: any) => d.ownerPersonId === forPersonId || d.joint),
    /** Set by the drafting service: the other document types drafted for this client. */
    draftTypes: [] as string[],
    trustName: `${client.name} Revocable Trust`,
    deceasedOn: rawClient.deceasedOn ?? null,
  };
}
export type Model = ReturnType<typeof buildModel>;
