// DEMO DATA ONLY: questionnaire answers for the made-up estate client files in src/estate/seed.ts.
//   - Robert and Linda Hayes: a finished questionnaire (they submitted it; it is in review).
//   - Daniel Reyes: part-way through, with a minor son, and a working client portal link.

import type { DB } from "../../db.ts";
import { addDays, type ISODate } from "../../dates.ts";
import { Estate } from "../store.ts";
import * as Q from "../questionnaire.ts";

export function seedQuestionnaire(db: DB, opts: { today: ISODate; hayes: number; users: { jordan: number } }) {
  const est = new Estate(db);
  const staff = { actor: { userId: opts.users.jordan }, today: opts.today };
  const client = { actor: { userId: null, viaPortal: true }, today: opts.today, portal: true };
  const q = Q.getQuestionnaire(db, null);

  // ---------------------------------------------------------------- Hayes (complete)
  const H = opts.hayes;
  const [robert, linda] = est.clients(H);
  const R = robert.id;
  const L = linda.id;
  const people = est.list(H, "people");
  const sarah = people.find((p: any) => p.firstName === "Sarah")!;
  const both = (key: string, r: unknown, l: unknown = r) => ({ [`${key}@${R}`]: r, [`${key}@${L}`]: l });
  Q.saveAnswers(
    est,
    H,
    q,
    {
      ...both("about.citizenship", "US citizen"),
      [`about.other_names@${L}`]: "Linda Marie Schultz (maiden name)",
      [`about.veteran@${L}`]: false,
      [`about.military_service@${R}`]: "U.S. Army, 1978 to 1982",
      ...both("marriage.prior", false),
      ...both("marriage.prenup", false),
      "family.has_children": true,
      "family.stepchildren": "no_stepchildren",
      "family.has_grandchildren": true,
      "family.excluded": false,
      "beneficiaries.has_others": true,
      ...both("gifts.residue", "spouse_then_children"),
      ...both("gifts.age", "25"),
      "gifts.tpp_list": "yes",
      ...both("health.living_will", "yes"),
      ...both("health.nutrition", "agent_decides", "withhold"),
      ...both("health.organ_donor", "yes"),
      ...both("health.hipaa", true),
      ...both("health.physician", "Dr. Anita Shah, Riverside Family Clinic (demo)"),
      ...both("health.existing", "no"),
      ...both("funeral.disposition", "burial"),
      ...both("funeral.place", "Kansas Veterans' Cemetery (demo)", "Next to Robert"),
      ...both("funeral.service", "funeral", "memorial"),
      [`funeral.honors@${R}`]: true,
      ...both("funeral.prepaid", "No"),
      "pets.has_pets": true,
      "pets.funds": 300000,
      "assets.has_real_estate": true,
      "kansas.homestead_acres": 0.3,
      "kansas.homestead_in_city": true,
      "kansas.homestead_occupants": "Just the two of us",
      "kansas.out_of_state": false,
      "documents.has_existing": true,
      "documents.changes": ["child", "assets"],
      "plan.concerns": ["avoid_probate", "business", "minors"],
      "plan.trust_interest": "no",
      "plan.advisors": "Greg Patel, Edward Jones (demo), 316-555-0160",
      "plan.review_reminders": "annual",
      "plan.questions": "Should the farm go into a trust, or is a transfer-on-death deed enough?",
      ...both("digital.content_access", "yes", "list_only"),
      "assets.investment.none": true,
      "assets.business.none": true,
      "assets.other.none": true,
      [`fid.digital.none@${L}`]: true,
    },
    staff,
  );
  for (const me of [R, L]) {
    Q.addGroupItem(est, H, q, "fid.pets", me, { personId: sarah.id, rank: "1" }, staff);
  }
  Q.addGroupItem(est, H, q, "assets.crypto", null, { description: "Bitcoin on Coinbase", ownerPersonId: R, valueCents: 300000, notes: "Recovery kit in the fire safe" }, staff);
  Q.addGroupItem(est, H, q, "documents.existing", null, { kind: "will", title: "Will signed 1998 (Robert)", ownerPersonId: R, originalLocation: "Safe deposit box, Prairie State Bank (demo)", notes: "Signed in Hutchinson, Kansas" }, staff);
  Q.addGroupItem(est, H, q, "documents.existing", null, { kind: "will", title: "Will signed 1998 (Linda)", ownerPersonId: L, originalLocation: "Safe deposit box, Prairie State Bank (demo)", notes: "Signed in Hutchinson, Kansas" }, staff);
  est.setAnswers(H, { "documents.uploads.none": true }, staff.actor);

  // ---------------------------------------------------------------- Reyes (part-way)
  const reyes = (db.prepare("SELECT id FROM estate_households WHERE name = 'Daniel Reyes' AND deleted_at IS NULL").get() as any)?.id as number | undefined;
  if (!reyes) return {};
  const [daniel] = est.clients(reyes);
  const D = daniel.id;
  Q.saveAnswers(
    est,
    reyes,
    q,
    {
      [`about.middle_name@${D}`]: "Antonio",
      [`about.phone@${D}`]: "913-555-0164",
      [`about.address@${D}`]: { line1: "8810 W 95th St", city: "Overland Park", state: "KS", zip: "66212", county: "Johnson" },
      [`about.citizenship@${D}`]: "US citizen",
      [`about.occupation@${D}`]: "Software engineer",
      [`about.veteran@${D}`]: false,
      [`about.marital_status@${D}`]: "divorced",
      [`marriage.prior@${D}`]: true,
      [`marriage.prior_details@${D}`]: "Married Ana Torres (demo) in 2013; divorced 2021 in Johnson County. One child together, Mateo.",
      "family.has_children": true,
    },
    client,
  );
  Q.addGroupItem(est, reyes, q, "family.children", null, { firstName: "Mateo", lastName: "Reyes", dob: addDays(opts.today, -8 * 365 - 40), relatedTo: "client1", relationship: "son" }, client);
  est.updateHousehold(reyes, { status: "in_progress" }, { userId: null });
  const { token } = est.newPortalToken(reyes, 60);
  est.log(reyes, staff.actor, "invite_sent", `household:${reyes}`);
  // Running `npm run seed` prints the demo client's link so the portal can be tried straight away.
  if (/seed\.ts$/.test(process.argv[1] ?? "")) console.log(`Demo client portal (Daniel Reyes): http://localhost:${process.env.PORT || 3000}/portal.html#${token}`);
  return { reyes, reyesPortalToken: token };
}
