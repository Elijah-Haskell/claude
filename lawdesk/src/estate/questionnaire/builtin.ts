// The built-in Kansas estate-planning questionnaire. Firms copy it and edit the copy
// (estate_questionnaires); this one never changes in the database.
//
// Shape (see src/estate/questionnaire.ts for the types and the rules):
//   section  { id, title, intro?, showIf?, questions }
//   question { key, label, type, help?, options?, required?, perClient?, showIf?, field?, householdField?,
//              group settings: entity, preset, match, fields, itemNoun, newPersonRole }
// perClient questions are asked of each client side by side; their answers are stored as key@personId.
// `field` stores the answer on the client's own record (estate_people) instead of as a free answer.
// Group questions ("add a child", "add an account") write rows straight into the structured tables.
//
// Wording is plain English for clients. Statements about Kansas law cite the statute and say only
// what the statute says (sources in /mnt/project-files/eternal-pro/raw/06-kansas-drafting-law.md).

import type { Question, Section, GroupField, Opt } from "../questionnaire.ts";

const o = (...pairs: [string, string][]): Opt[] => pairs.map(([value, label]) => ({ value, label }));

const OWNERSHIP_OPTS = o(
  ["individual", "In my name only"],
  ["joint_survivorship", "Jointly, passes to the survivor"],
  ["tenants_in_common", "Jointly, each owns a share"],
  ["pod_tod", "Has a payable- or transfer-on-death beneficiary"],
  ["beneficiary_designation", "Has a named beneficiary"],
  ["trust", "In a trust"],
  ["business", "Owned by a business"],
  ["other", "Other / not sure"],
);
const RANK_OPTS = o(["1", "First choice"], ["2", "First backup"], ["3", "Second backup"]);

const owner: GroupField = { key: "ownerPersonId", label: "Whose is it?", type: "client" };
const ownership: GroupField = { key: "ownership", label: "How is it owned?", type: "choice", options: OWNERSHIP_OPTS };
const value: GroupField = { key: "valueCents", label: "About how much is it worth?", type: "money", help: "A rough figure is fine." };
const beneficiary: GroupField = { key: "titleNotes", label: "Named beneficiary, if any", type: "text", help: "Who the account pays to when you die, if you have filled in a beneficiary form." };
const last4: GroupField = { key: "accountLast4", label: "Last 4 digits of the account number", type: "text", help: "Only the last four. Never the full number." };
const notes: GroupField = { key: "notes", label: "Anything we should know", type: "longtext" };

function assetGroup(key: string, category: string, label: string, itemNoun: string, fields: GroupField[], help?: string): Question {
  return { key, label, help, type: "group", entity: "assets", preset: { category }, itemNoun, fields };
}

function fidGroup(key: string, role: string, label: string, help: string, showIf?: Question["showIf"]): Question {
  return {
    key,
    label,
    help,
    type: "group",
    perClient: true,
    entity: "fiduciaries",
    preset: { role },
    itemNoun: "person",
    newPersonRole: "fiduciary",
    showIf,
    fields: [
      { key: "personId", label: "Who?", type: "person", required: true },
      { key: "rank", label: "Order", type: "choice", options: RANK_OPTS, required: true },
      { key: "notes", label: "Notes", type: "text" },
    ],
  };
}

export const BUILT_IN_SECTIONS: Section[] = [
  {
    id: "about",
    title: "About you",
    intro: "The basics we need to prepare your documents. If you are planning as a couple, each of you answers side by side.",
    questions: [
      { key: "about.first_name", label: "First name", type: "text", perClient: true, field: "firstName", required: true, core: true },
      { key: "about.middle_name", label: "Middle name", type: "text", perClient: true, field: "middleName" },
      { key: "about.last_name", label: "Last name", type: "text", perClient: true, field: "lastName", required: true, core: true },
      { key: "about.suffix", label: "Suffix (Jr., III)", type: "text", perClient: true, field: "suffix" },
      { key: "about.other_names", label: "Other names you have used", type: "text", perClient: true, help: "Maiden name, earlier married names, nicknames on accounts." },
      { key: "about.dob", label: "Date of birth", type: "date", perClient: true, field: "dob", required: true },
      { key: "about.ssn", label: "Social Security number", type: "ssn", perClient: true, field: "ssn", help: "Optional. Stored encrypted. After you save it, only the last four digits are ever shown." },
      { key: "about.phone", label: "Phone", type: "phone", perClient: true, field: "phone", required: true },
      { key: "about.email", label: "Email", type: "email", perClient: true, field: "email", required: true },
      { key: "about.address", label: "Home address", type: "address", perClient: true, field: "address", required: true, help: "Include your county. Kansas documents and court filings are made by county." },
      {
        key: "about.citizenship",
        label: "Citizenship",
        type: "choice",
        perClient: true,
        field: "citizenship",
        options: o(["US citizen", "US citizen"], ["Permanent resident", "Permanent resident (green card)"], ["Other", "Other"]),
      },
      { key: "about.occupation", label: "Occupation", type: "text", perClient: true, field: "occupation" },
      { key: "about.veteran", label: "Have you served in the military?", type: "yesno", perClient: true, field: "veteran" },
      { key: "about.military_service", label: "Branch and years of service", type: "text", perClient: true, showIf: { key: "about.veteran", isTrue: true }, help: "Veterans may be eligible for burial and funeral honors." },
    ],
  },
  {
    id: "marriage",
    title: "Marriage and family history",
    intro: "Kansas gives a surviving spouse rights that grow with the length of the marriage (K.S.A. 59-6a202), so dates matter.",
    questions: [
      {
        key: "about.marital_status",
        label: "Marital status",
        type: "choice",
        perClient: true,
        field: "maritalStatus",
        required: true,
        options: o(["single", "Single, never married"], ["married", "Married"], ["separated", "Separated"], ["divorced", "Divorced"], ["widowed", "Widowed"]),
      },
      { key: "marriage.date", label: "Date of your current marriage", type: "date", perClient: true, field: "marriageDate", showIf: { key: "about.marital_status", oneOf: ["married", "separated"] }, required: true },
      { key: "marriage.prior", label: "Have you been married before?", type: "yesno", perClient: true },
      {
        key: "marriage.prior_details",
        label: "Earlier marriages",
        type: "longtext",
        perClient: true,
        field: "priorMarriages",
        showIf: { any: [{ key: "marriage.prior", isTrue: true }, { key: "about.marital_status", oneOf: ["divorced", "widowed"] }] },
        help: "For each: spouse's name, date married, date and how it ended (divorce or death), and any children together. Include an earlier marriage to your current spouse.",
      },
      { key: "marriage.prenup", label: "Do you have a prenuptial or postnuptial agreement?", type: "yesno", perClient: true, field: "hasPrenup", showIf: { key: "about.marital_status", oneOf: ["married", "separated"] } },
      {
        key: "marriage.decree_obligations",
        label: "Does a divorce decree or settlement require you to keep life insurance, pay support, or leave anything to a former spouse or children?",
        type: "longtext",
        perClient: true,
        showIf: { any: [{ key: "about.marital_status", equals: "divorced" }, { key: "marriage.prior", isTrue: true }] },
      },
      { key: "marriage.late_spouse", label: "Your late spouse's name and date of death", type: "text", perClient: true, showIf: { key: "about.marital_status", equals: "widowed" } },
      { key: "marriage.late_spouse_settled", label: "Has your late spouse's estate been settled, and is everything retitled in your name?", type: "choice", perClient: true, showIf: { key: "about.marital_status", equals: "widowed" }, options: o(["yes", "Yes"], ["no", "No"], ["not_sure", "Not sure"]) },
    ],
  },
  {
    id: "children",
    title: "Children and grandchildren",
    intro: "List all of your children, including adopted children, stepchildren, children from earlier relationships, and any child who has died.",
    questions: [
      { key: "family.has_children", label: "Do you have any children (living or deceased)?", type: "yesno", required: true },
      {
        key: "family.children",
        label: "Your children",
        type: "group",
        entity: "people",
        preset: { role: "child" },
        itemNoun: "child",
        showIf: { key: "family.has_children", isTrue: true },
        fields: [
          { key: "firstName", label: "First name", type: "text", required: true },
          { key: "middleName", label: "Middle name", type: "text" },
          { key: "lastName", label: "Last name", type: "text", required: true },
          { key: "dob", label: "Date of birth", type: "date", required: true },
          { key: "relatedTo", label: "Whose child?", type: "relatedTo" },
          { key: "relationship", label: "Relationship", type: "text", help: "Son, daughter, stepdaughter, adopted son…" },
          { key: "phone", label: "Phone", type: "phone" },
          { key: "email", label: "Email", type: "email" },
          { key: "specialNeeds", label: "Does this child have a disability or special needs?", type: "yesno" },
          { key: "deceasedOn", label: "If this child has died, the date of death", type: "date" },
          { key: "notes", label: "Anything else (for a child who has died: the names of their children)", type: "longtext" },
        ],
      },
      { key: "family.stepchildren", label: "Should stepchildren be treated the same as your own children in your plan?", type: "choice", showIf: { key: "family.has_children", isTrue: true }, options: o(["yes", "Yes"], ["no", "No"], ["no_stepchildren", "We have no stepchildren"], ["discuss", "I'd like to discuss it"]) },
      { key: "family.has_grandchildren", label: "Do you have grandchildren?", type: "yesno", showIf: { key: "family.has_children", isTrue: true } },
      {
        key: "family.grandchildren",
        label: "Your grandchildren",
        type: "group",
        entity: "people",
        preset: { role: "grandchild" },
        itemNoun: "grandchild",
        showIf: { key: "family.has_grandchildren", isTrue: true },
        fields: [
          { key: "firstName", label: "First name", type: "text", required: true },
          { key: "lastName", label: "Last name", type: "text", required: true },
          { key: "dob", label: "Date of birth", type: "date" },
          { key: "relationship", label: "Whose child are they?", type: "text", help: "e.g. Sarah's daughter" },
          { key: "specialNeeds", label: "Disability or special needs?", type: "yesno" },
        ],
      },
      {
        key: "family.special_needs_details",
        label: "Tell us about the special needs, and any government benefits (such as SSI or Medicaid) they receive or may need.",
        type: "longtext",
        showIf: { fact: "special_needs" },
        help: "An inheritance paid outright can affect some benefits. Your lawyer will talk with you about the options.",
      },
      { key: "family.excluded", label: "Is there anyone you intend to leave out of your plan, or give less to, on purpose?", type: "yesno" },
      { key: "family.excluded_details", label: "Who, and anything you want us to know about why", type: "longtext", showIf: { key: "family.excluded", isTrue: true } },
    ],
  },
  {
    id: "guardians",
    title: "Guardians for minor children",
    intro: "A parent can nominate, in a will or trust, a guardian to raise minor children and a conservator to manage their money (K.S.A. 59-3054). If it ever comes to that, the court makes the final appointment.",
    showIf: { fact: "has_minor_children" },
    questions: [
      fidGroup("fid.guardian", "guardian_minor", "Guardian of your minor children", "The person who would raise your children. Name backups in order."),
      fidGroup("fid.conservator", "conservator_minor", "Who should manage your children's money?", "Often the same person as the guardian, but it doesn't have to be."),
      { key: "guardians.wishes", label: "Anything the guardian should know (schooling, faith, keeping siblings together)", type: "longtext" },
    ],
  },
  {
    id: "beneficiaries",
    title: "Other beneficiaries and charities",
    intro: "Anyone besides your children you would like to leave something to: family, friends or charities.",
    questions: [
      { key: "beneficiaries.has_others", label: "Is there anyone else you would like to include?", type: "yesno" },
      {
        key: "beneficiaries.others",
        label: "Other people and charities",
        type: "group",
        entity: "people",
        preset: { role: "beneficiary" },
        match: { role: ["beneficiary", "charity", "parent", "sibling", "other"] },
        itemNoun: "person or charity",
        showIf: { key: "beneficiaries.has_others", isTrue: true },
        fields: [
          { key: "role", label: "Who are they?", type: "choice", options: o(["beneficiary", "Family member or friend"], ["parent", "Parent"], ["sibling", "Brother or sister"], ["charity", "Charity or organization"]), required: true },
          { key: "firstName", label: "First name", type: "text" },
          { key: "lastName", label: "Last name", type: "text" },
          { key: "organization", label: "Charity or organization name", type: "text" },
          { key: "relationship", label: "Relationship to you", type: "text" },
          { key: "relatedTo", label: "Related to", type: "relatedTo" },
          { key: "phone", label: "Phone", type: "phone" },
          { key: "email", label: "Email", type: "email" },
          { key: "specialNeeds", label: "Disability or special needs?", type: "yesno" },
        ],
      },
    ],
  },
  {
    id: "gifts",
    title: "Who gets what",
    intro: "Tell us in your own words; your lawyer will turn it into the right language.",
    questions: [
      {
        key: "gifts.residue",
        label: "Who should receive everything else (the \"rest\" of your estate)?",
        type: "choice",
        perClient: true,
        required: true,
        options: o(["spouse_then_children", "My spouse, then my children equally"], ["children", "My children equally"], ["other", "Something else (describe below)"], ["discuss", "I'd like to discuss it"]),
      },
      { key: "gifts.residue_details", label: "Describe how you would like it divided", type: "longtext", perClient: true, showIf: { key: "gifts.residue", oneOf: ["other", "discuss"] } },
      {
        key: "gifts.age",
        label: "At what age should a child or young beneficiary receive their inheritance outright?",
        type: "choice",
        perClient: true,
        options: o(["18", "18"], ["21", "21"], ["25", "25"], ["30", "30"], ["staged", "In stages (for example, half at 25 and half at 30)"], ["discuss", "I'd like to discuss it"]),
        help: "Until then it can be held in trust for them.",
      },
      {
        key: "gifts.specific",
        label: "Specific gifts: an item, an amount of money, or a share to a particular person or charity",
        type: "group",
        perClient: true,
        entity: "gifts",
        preset: { kind: "specific" },
        match: { kind: ["specific", "cash"] },
        itemNoun: "gift",
        newPersonRole: "beneficiary",
        fields: [
          { key: "kind", label: "Kind of gift", type: "choice", options: o(["specific", "An item"], ["cash", "An amount of money"]), required: true },
          { key: "beneficiaryPersonId", label: "To whom?", type: "person", required: true },
          { key: "description", label: "What is it?", type: "text" },
          { key: "amountCents", label: "Amount", type: "money" },
          { key: "conditions", label: "Conditions, if any", type: "text" },
        ],
      },
      {
        key: "gifts.tpp_list",
        label: "Would you like to leave personal belongings (jewelry, furniture, keepsakes) using a separate written list?",
        type: "choice",
        options: o(["yes", "Yes"], ["no", "No"], ["not_sure", "Not sure"]),
        help: "Kansas lets a will refer to a separate signed list for tangible personal property (K.S.A. 59-623). It can't be used for money, securities or business property.",
      },
    ],
  },
  {
    id: "fiduciaries",
    title: "People you trust",
    intro: "The people who would act for you. Name a first choice and at least one backup for each role. You can name the same person for several roles.",
    questions: [
      fidGroup("fid.executor", "executor", "Executor", "Settles your estate after you die: collects what you own, pays debts and taxes, and distributes the rest."),
      fidGroup("fid.trustee", "trustee", "Successor trustee", "Manages your trust if you can't, and after you die.", { key: "plan.trust_interest", oneOf: ["yes", "not_sure"] }),
      fidGroup("fid.financial", "financial_agent", "Financial power of attorney agent", "Handles your money and property if you can't, while you are alive."),
    ],
  },
  {
    id: "health",
    title: "Health care wishes",
    intro: "These answers help us prepare a durable power of attorney for health care decisions and, if you want one, a living will. Your lawyer will go through them with you.",
    questions: [
      fidGroup("fid.health", "healthcare_agent", "Health care agent", "Makes medical decisions for you when you can't make them yourself."),
      {
        key: "health.living_will",
        label: "If you had a terminal condition and treatment would only prolong dying, would you want life-sustaining treatment withheld or withdrawn?",
        type: "choice",
        perClient: true,
        options: o(["yes", "Yes, I want a living will that says so"], ["no", "No"], ["agent_decides", "Let my health care agent decide"], ["discuss", "I'd like to discuss it"]),
      },
      {
        key: "health.nutrition",
        label: "Tube feeding and IV fluids in that situation",
        type: "choice",
        perClient: true,
        options: o(["withhold", "Withhold them"], ["provide", "Provide them"], ["agent_decides", "Let my agent decide"], ["discuss", "I'd like to discuss it"]),
      },
      {
        key: "health.organ_donor",
        label: "Organ and tissue donation",
        type: "choice",
        perClient: true,
        options: o(["yes", "Yes, any organs or tissue"], ["some", "Only some (describe below)"], ["no", "No"], ["undecided", "Undecided"]),
      },
      { key: "health.organ_details", label: "Which organs or tissue, and for what purpose", type: "text", perClient: true, showIf: { key: "health.organ_donor", equals: "some" } },
      { key: "health.hipaa", label: "Should the people you name be able to see your medical records?", type: "yesno", perClient: true },
      { key: "health.physician", label: "Your primary doctor (name and clinic)", type: "text", perClient: true },
      { key: "health.existing", label: "Do you already have a DNR order or a TPOPP form signed with your doctor?", type: "choice", perClient: true, options: o(["dnr", "DNR order"], ["tpopp", "TPOPP form"], ["both", "Both"], ["no", "No"], ["not_sure", "Not sure"]) },
      { key: "health.notes", label: "Other wishes about your care", type: "longtext", perClient: true },
    ],
  },
  {
    id: "final",
    title: "Final wishes",
    questions: [
      { key: "funeral.disposition", label: "Burial or cremation?", type: "choice", perClient: true, options: o(["burial", "Burial"], ["cremation", "Cremation"], ["donation", "Body donation to science"], ["undecided", "Undecided / family decides"]) },
      { key: "funeral.place", label: "Where? (cemetery, or where ashes should go)", type: "text", perClient: true },
      { key: "funeral.service", label: "What kind of service?", type: "choice", perClient: true, options: o(["funeral", "Funeral"], ["memorial", "Memorial service"], ["celebration", "Celebration of life"], ["private", "Private, family only"], ["none", "No service"], ["undecided", "Family decides"]) },
      { key: "funeral.honors", label: "Would you like military funeral honors?", type: "yesno", perClient: true, showIf: { key: "about.veteran", isTrue: true } },
      { key: "funeral.prepaid", label: "Have you prepaid or prearranged a funeral? With whom?", type: "text", perClient: true },
      { key: "funeral.notes", label: "Anything else (music, readings, who to tell)", type: "longtext", perClient: true },
    ],
  },
  {
    id: "pets",
    title: "Pets",
    questions: [
      { key: "pets.has_pets", label: "Do you have pets?", type: "yesno" },
      { key: "pets.notes", label: "Tell us about them (names, kinds, ages, any special care)", type: "longtext", showIf: { fact: "has_pets" } },
      fidGroup("fid.pets", "pet_caretaker", "Who should care for your pets?", "Ask them first if you can.", { fact: "has_pets" }),
      { key: "pets.funds", label: "Money to set aside for their care, if any", type: "money", showIf: { fact: "has_pets" } },
    ],
  },
  {
    id: "assets",
    title: "What you own",
    intro: "Approximate values are fine. For accounts, give only the last four digits. Don't type any passwords here.",
    questions: [
      assetGroup("assets.bank", "bank", "Bank and credit union accounts", "account", [{ key: "description", label: "Kind of account", type: "text", required: true, help: "Checking, savings, CD…" }, { key: "institution", label: "Bank", type: "text" }, last4, owner, ownership, value, beneficiary]),
      assetGroup("assets.investment", "investment", "Investment and brokerage accounts", "account", [{ key: "description", label: "Kind of account", type: "text", required: true }, { key: "institution", label: "Company", type: "text" }, last4, owner, ownership, value, beneficiary]),
      assetGroup("assets.retirement", "retirement", "Retirement accounts (401(k), IRA, pension)", "account", [{ key: "description", label: "Kind of account", type: "text", required: true, help: "401(k), Roth IRA, KPERS pension…" }, { key: "institution", label: "Company", type: "text" }, last4, owner, value, { ...beneficiary, label: "Named beneficiaries" }]),
      { key: "assets.has_real_estate", label: "Do you own any real estate (your home, land, a cabin, rentals, mineral rights)?", type: "yesno", required: true },
      {
        key: "assets.real_estate",
        label: "Real estate",
        type: "group",
        entity: "assets",
        preset: { category: "real_estate" },
        itemNoun: "property",
        showIf: { fact: "has_real_estate" },
        fields: [
          { key: "description", label: "What is it?", type: "text", required: true, help: "Our home, 80 acres of farmland, lake cabin…" },
          { key: "address", label: "Address and county", type: "address" },
          { key: "county", label: "County", type: "text" },
          { key: "isHomestead", label: "Is this your home (where you live)?", type: "yesno" },
          owner,
          ownership,
          value,
          { key: "legalDescription", label: "Legal description, if you have the deed handy", type: "longtext", help: "Optional. We can look it up from county records." },
          { key: "notes", label: "Mortgage, renters, or anything else", type: "longtext" },
        ],
      },
      { key: "kansas.homestead_acres", label: "About how many acres is your home on?", type: "number", showIf: { fact: "has_real_estate" }, help: "Kansas protects a family home of up to 160 acres outside a city, or 1 acre inside one (K.S.A. 59-401)." },
      { key: "kansas.homestead_in_city", label: "Is your home inside city limits?", type: "yesno", showIf: { fact: "has_real_estate" } },
      { key: "kansas.homestead_occupants", label: "Who lives in your home besides you?", type: "text", showIf: { fact: "has_real_estate" } },
      { key: "kansas.out_of_state", label: "Do you own real estate outside Kansas?", type: "yesno", showIf: { fact: "has_real_estate" }, help: "Property in another state may need its own court process there unless it's planned for." },
      { key: "kansas.out_of_state_details", label: "Which states?", type: "text", showIf: { key: "kansas.out_of_state", isTrue: true } },
      assetGroup("assets.life_insurance", "life_insurance", "Life insurance", "policy", [
        { key: "description", label: "Kind of policy", type: "text", required: true, help: "Term, whole life, through work…" },
        { key: "institution", label: "Insurance company", type: "text" },
        { key: "insuredPersonId", label: "Whose life is insured?", type: "client" },
        { key: "faceAmountCents", label: "Death benefit", type: "money" },
        { ...beneficiary, label: "Named beneficiaries" },
      ]),
      assetGroup("assets.business", "business", "Businesses and farms you own a part of", "business", [{ key: "description", label: "Business name and kind", type: "text", required: true }, owner, { key: "titleNotes", label: "Your share, and any partners or buy-sell agreement", type: "text" }, value]),
      assetGroup("assets.vehicles", "vehicle", "Vehicles, boats and trailers", "vehicle", [{ key: "description", label: "Year, make and model", type: "text", required: true }, owner, ownership, value, { key: "titleNotes", label: "Transfer-on-death beneficiary on the title, if any", type: "text" }]),
      assetGroup("assets.crypto", "crypto", "Cryptocurrency", "holding", [{ key: "description", label: "What and where", type: "text", required: true, help: "e.g. Bitcoin on Coinbase, or a hardware wallet" }, owner, value, { key: "notes", label: "Where the recovery information is kept (not the phrase itself)", type: "text" }]),
      assetGroup("assets.valuables", "personal_property", "Valuable belongings and collections", "item", [{ key: "description", label: "What is it?", type: "text", required: true }, owner, value, notes]),
      assetGroup("assets.other", "other", "Anything else (annuities, money owed to you, royalties, mineral rights)", "asset", [{ key: "description", label: "What is it?", type: "text", required: true }, owner, value, notes]),
    ],
  },
  {
    id: "debts",
    title: "What you owe",
    questions: [
      {
        key: "debts.list",
        label: "Mortgages, loans and credit cards",
        type: "group",
        entity: "debts",
        preset: { kind: "other" },
        match: {},
        itemNoun: "debt",
        fields: [
          { key: "kind", label: "Kind", type: "choice", required: true, options: o(["mortgage", "Mortgage"], ["heloc", "Home equity line"], ["auto_loan", "Car loan"], ["credit_card", "Credit card"], ["student_loan", "Student loan"], ["personal_loan", "Personal loan"], ["medical", "Medical bills"], ["tax", "Taxes owed"], ["business", "Business debt"], ["other", "Other"]) },
          { key: "creditor", label: "Lender", type: "text", required: true },
          owner,
          { key: "joint", label: "Do you owe it jointly?", type: "yesno" },
          { key: "balanceCents", label: "About how much is owed?", type: "money" },
          notes,
        ],
      },
    ],
  },
  {
    id: "digital",
    title: "Online accounts",
    intro:
      "Kansas law (K.S.A. 58-4801 et seq.) lets you decide whether the person handling your affairs may read the contents of your email and messages, or only see a list of your accounts. A setting you choose inside a service's own tool, such as Google's Inactive Account Manager or a Facebook legacy contact, overrides your documents for that account. Please don't type passwords here.",
    questions: [
      {
        key: "digital.content_access",
        label: "May your executor and agents read the contents of your email, messages and files?",
        type: "choice",
        perClient: true,
        options: o(["yes", "Yes"], ["list_only", "No, only see a list of my accounts"], ["discuss", "I'd like to discuss it"]),
      },
      {
        key: "digital.accounts",
        label: "Important online accounts",
        type: "group",
        entity: "digital",
        preset: { category: "other" },
        match: {},
        itemNoun: "account",
        newPersonRole: "beneficiary",
        help: "Email, social media, photos, online banking, crypto exchanges, password managers, websites, anything with value or memories.",
        fields: [
          { key: "category", label: "Kind", type: "choice", required: true, options: o(["email", "Email"], ["social_media", "Social media"], ["photos", "Photos"], ["cloud_storage", "Cloud storage"], ["financial", "Online banking or investing"], ["crypto_wallet", "Crypto exchange or wallet"], ["password_manager", "Password manager"], ["shopping", "Shopping"], ["subscriptions", "Subscriptions"], ["domains_websites", "Website or domain"], ["business_accounts", "Business account"], ["devices", "Phone or computer"], ["other", "Other"]) },
          { key: "service", label: "Service", type: "text", required: true, help: "Gmail, Facebook, iCloud…" },
          { key: "username", label: "Username or email used (not the password)", type: "text" },
          owner,
          { key: "instruction", label: "What should happen to it?", type: "choice", options: o(["close", "Close it"], ["memorialize", "Memorialize it"], ["transfer", "Give it to someone"], ["archive_then_close", "Download a copy, then close it"], ["keep_active", "Keep it active"], ["fiduciary_decides", "Let my executor decide"]) },
          { key: "recipientPersonId", label: "Give it or a copy to", type: "person" },
          { key: "onlineToolUsed", label: "Have you set up the service's own legacy or inactive-account tool?", type: "yesno" },
        ],
      },
      fidGroup("fid.digital", "digital_executor", "Who should handle your online accounts?", "Often the same person as your executor."),
    ],
  },
  {
    id: "documents",
    title: "Documents you have now",
    intro: "Earlier wills, trusts and powers of attorney matter even if you plan to replace them. Upload copies if you have them.",
    questions: [
      { key: "documents.has_existing", label: "Do you have a will, trust, power of attorney or living will now?", type: "yesno", required: true },
      {
        key: "documents.existing",
        label: "Your current documents",
        type: "group",
        entity: "vault",
        preset: { kind: "will" },
        match: { kind: ["will", "trust", "poa_financial", "poa_health", "living_will", "deed", "prenup", "divorce_decree", "other"] },
        itemNoun: "document",
        showIf: { key: "documents.has_existing", isTrue: true },
        fields: [
          { key: "kind", label: "Kind", type: "choice", required: true, options: o(["will", "Will"], ["trust", "Trust"], ["poa_financial", "Financial power of attorney"], ["poa_health", "Health care power of attorney"], ["living_will", "Living will"], ["deed", "Deed"], ["prenup", "Prenuptial or postnuptial agreement"], ["divorce_decree", "Divorce decree"], ["other", "Other"]) },
          { key: "title", label: "Name and date", type: "text", required: true, help: "e.g. Will signed 2009" },
          owner,
          { key: "originalLocation", label: "Where is the signed original?", type: "text", help: "Home safe, safe deposit box at…, the lawyer who drafted it" },
          { key: "notes", label: "Where and by whom it was signed", type: "text", help: "The state where a will was signed can matter." },
        ],
      },
      { key: "documents.changes", label: "Since your current documents were signed, have any of these happened?", type: "multi", showIf: { key: "documents.has_existing", isTrue: true }, options: o(["marriage", "Marriage"], ["divorce", "Divorce"], ["child", "A child born or adopted"], ["death", "A death in the family"], ["moved", "A move from another state"], ["assets", "A big change in what you own"]) },
      { key: "documents.uploads", label: "Upload copies (optional)", type: "upload", help: "Photos or PDFs of your current will, trust, deeds, beneficiary forms or statements. Files go into your secure file with the firm." },
      { key: "plan.existing_documents", label: "Anything else about your current documents", type: "longtext" },
    ],
  },
  {
    id: "goals",
    title: "Goals and concerns",
    questions: [
      { key: "plan.goals", label: "In your own words, what do you want your plan to do?", type: "longtext", required: true },
      {
        key: "plan.concerns",
        label: "Which of these matter to you?",
        type: "multi",
        options: o(
          ["avoid_probate", "Avoiding probate"],
          ["privacy", "Keeping things private"],
          ["minors", "Providing for minor children"],
          ["blended", "A blended family"],
          ["special_needs", "A family member with special needs"],
          ["protect", "Protecting an inheritance from divorce or creditors"],
          ["long_term_care", "Paying for long-term care"],
          ["business", "Passing on a business or farm"],
          ["charity", "Giving to charity"],
          ["taxes", "Taxes"],
        ),
      },
      { key: "plan.trust_interest", label: "Are you interested in a revocable living trust?", type: "choice", options: o(["yes", "Yes"], ["no", "No"], ["not_sure", "Not sure; please explain the options"]), help: "A trust can let property pass without probate. Your lawyer will explain whether it makes sense for you." },
      { key: "plan.advisors", label: "Your financial advisor, accountant or insurance agent, if you'd like us to work with them", type: "longtext" },
      {
        key: "plan.review_reminders",
        label: "How often should we remind you to review your plan?",
        type: "choice",
        householdField: "reviewFrequency",
        options: o(["annual", "Once a year"], ["semiannual", "Twice a year"], ["quarterly", "Every three months"], ["off", "No reminders"]),
      },
      { key: "plan.questions", label: "Questions for your lawyer", type: "longtext" },
    ],
  },
];
