// Health care power of attorney (K.S.A. 58-632 statutory form; execution 58-629) and living will
// declaration (K.S.A. 65-28,103). Only the headings and the living will's opening line were read
// verbatim; the body of each statutory form is a placeholder for the attorney to insert.

import { andList, type Block } from "../engine.ts";
import { acknowledgment, placeholder, src, type Template, witnessBlock } from "./common.ts";

export const healthcarePoa: Template = {
  type: "healthcare_poa",
  version: "KS-HCPOA (58-632) 2026.12-1",
  title: (m) => `Durable power of attorney for health care decisions of ${m.client.name}`,
  sources: [
    src("hc_poa_form", "verbatim", "Title only: \"DURABLE POWER OF ATTORNEY FOR HEALTH CARE DECISIONS\"."),
    src("hc_poa_form", "placeholder", "The body of the statutory form (general authority, limitations, effective time, revocation, execution, witness statement)."),
    src("hc_poa_execution", "rule", "Two qualified witnesses or a notary; agent and witness disqualifications."),
    src("acknowledgment", "verbatim"),
  ],
  blocks: (m) => {
    const c = m.client;
    const ag = m.hcAgents;
    const donor = m.answers["health.organ_donor"];
    const b: Block[] = [
      { t: "title", text: "DURABLE POWER OF ATTORNEY FOR HEALTH CARE DECISIONS" },
      placeholder(
        "hc_poa_form",
        `the statutory form, completed with: principal ${c.name}${c.address ? ` of ${c.address}` : ""}; agent ${ag[0]?.name ?? "[agent]"}${ag[0]?.address ? ` of ${ag[0].address}` : ""}${ag.length > 1 ? `; alternate ${andList(ag.slice(1).map((a) => a.name), "then")}` : ""}`,
      ),
      { t: "note", text: () => `Facts from the client file for the special instructions blank: ${donor ? `organ donor answer "${donor}"; ` : ""}${m.answers["health.notes"] ? `health notes "${m.answers["health.notes"]}"; ` : ""}review the client's wishes at the meeting.` },
      { t: "note", text: "Agent eligibility (K.S.A. 58-629): the principal's treating health care provider, its employees, and employees, owners, directors or officers of a care facility may not serve unless related to the principal. Confirm for each agent." },
      { t: "p", text: "Signed on ________________, at ______________________, Kansas.", keep: true },
      { t: "sig", label: "Principal", name: () => c.name },
      { t: "h", text: "WITNESSES" },
      placeholder("hc_poa_form", "the witnesses' statement of qualification from the statutory form"),
      ...witnessBlock(2),
      { t: "h", text: "(OR) NOTARY" },
      ...acknowledgment(c.name),
      { t: "note", text: "Use either two qualified witnesses or the notary, not necessarily both (K.S.A. 58-629). Witnesses may not be the agent, a relative by blood, marriage or adoption, a person entitled to any part of the estate, or a person directly financially responsible for the principal's health care." },
    ];
    return b;
  },
};

export const livingWill: Template = {
  type: "living_will",
  version: "KS-LW (65-28,103) 2026.12-1",
  title: (m) => `Living will declaration of ${m.client.name}`,
  sources: [
    src("living_will", "verbatim", "Heading \"DECLARATION\" and the opening line \"Declaration made this ___ day of ___ (month, year).\""),
    src("living_will", "placeholder", "The rest of the statutory form (directive, family and physician paragraph, competence statement, witness statement, notary block)."),
    src("acknowledgment", "verbatim"),
  ],
  blocks: (m) => {
    const c = m.client;
    return [
      { t: "title", text: "DECLARATION" },
      { t: "p", text: "Declaration made this ___________ day of ______ (month, year)." },
      placeholder("living_will", `the body of the statutory declaration, beginning with the declarant's name (${c.name}), through the declarant's statement of competence`),
      { t: "p", text: "Signed ________________", keep: true },
      { t: "sig", label: "Declarant", name: () => c.name },
      { t: "p", text: (s) => `City, County, and State of Residence: ${s.$v(m.clientCity, "client city")}, ${m.clientCounty ? `${m.clientCounty} County` : s.$v(null, "client county")}, ${s.$v(m.clientState === "KS" ? "Kansas" : m.clientState, "client state")}` },
      { t: "h", text: "WITNESSES" },
      placeholder("living_will", "the witnesses' attestation from the statutory form"),
      ...witnessBlock(2),
      { t: "h", text: "(OR) NOTARY" },
      ...acknowledgment(c.name),
      { t: "note", text: "Two witnesses at least 18 years old, or a notary (K.S.A. 65-28,103). Witnesses may not be the person who signed for the declarant, a relative by blood or marriage, a person entitled to any part of the estate, or a person directly financially responsible for the declarant's medical care. The form may include other specific directions." },
    ];
  },
};
