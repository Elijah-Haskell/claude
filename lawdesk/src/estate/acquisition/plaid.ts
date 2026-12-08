// Plaid adapter: link a client's bank, brokerage and loan accounts and turn them into proposals.
// UNTESTED AGAINST LIVE PLAID: the tests replace fetch with canned responses shaped like Plaid's
// documented ones. Try it in Plaid's sandbox (PLAID_ENV=sandbox) before using it with a client.
//
// Settings (environment): PLAID_CLIENT_ID, PLAID_SECRET, PLAID_ENV (sandbox | production;
// default sandbox), optional PLAID_PRODUCTS (default "transactions"), PLAID_REDIRECT_URI.
//
// Flow: the app's Content-Security-Policy only allows its own scripts, so instead of loading
// Plaid's Link script into the page we use Plaid Hosted Link: /link/token/create with
// hosted_link returns a Plaid page address that opens in a new tab (staff send it to the client
// or open it with them). When it's done, "Check for finished links" calls /link/token/get to
// collect the public token, exchanges it (/item/public_token/exchange) and reads
// /accounts/get, /investments/holdings/get and /liabilities/get. The access token is stored
// encrypted (crypto.ts) and never sent to the browser.
// Hosted Link may need to be enabled on the firm's Plaid account.

import { EngineError } from "../../engine.ts";
import type { Proposal } from "./proposals.ts";

export interface PlaidConfig {
  clientId: string;
  secret: string;
  env: "sandbox" | "production";
  products: string[];
  redirectUri: string | null;
}

export function plaidConfig(env: Record<string, string | undefined> = process.env): PlaidConfig | null {
  if (!env.PLAID_CLIENT_ID || !env.PLAID_SECRET) return null;
  const e = env.PLAID_ENV === "production" ? "production" : "sandbox";
  return { clientId: env.PLAID_CLIENT_ID, secret: env.PLAID_SECRET, env: e, products: (env.PLAID_PRODUCTS || "transactions").split(",").map((s) => s.trim()).filter(Boolean), redirectUri: env.PLAID_REDIRECT_URI || null };
}

export class Plaid {
  cfg: PlaidConfig;
  f: typeof fetch;
  constructor(cfg: PlaidConfig, f: typeof fetch = fetch) {
    this.cfg = cfg;
    this.f = f;
  }
  get base() {
    return this.cfg.env === "production" ? "https://production.plaid.com" : "https://sandbox.plaid.com";
  }
  async call(path: string, body: Record<string, unknown>): Promise<any> {
    let res: Response;
    try {
      res = await this.f(this.base + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: this.cfg.clientId, secret: this.cfg.secret, ...body }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e: any) {
      throw new EngineError(`Couldn't reach Plaid: ${e.message}`, 502);
    }
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      // PRODUCTS_NOT_SUPPORTED / NO_INVESTMENT_ACCOUNTS etc. are expected for some institutions.
      const err = new EngineError(`Plaid: ${j.display_message || j.error_message || `request failed (${res.status})`}`, 502) as EngineError & { plaidCode?: string };
      err.plaidCode = j.error_code;
      throw err;
    }
    return j;
  }

  /** A Link token plus the Hosted Link page address. */
  async linkToken(householdId: number, clientName: string) {
    const j = await this.call("/link/token/create", {
      client_name: clientName.slice(0, 30) || "Law firm",
      language: "en",
      country_codes: ["US"],
      user: { client_user_id: `household-${householdId}` },
      products: this.cfg.products,
      optional_products: ["investments", "liabilities"].filter((p) => !this.cfg.products.includes(p)),
      hosted_link: {},
      ...(this.cfg.redirectUri ? { redirect_uri: this.cfg.redirectUri } : {}),
    });
    return { linkToken: j.link_token as string, expiration: j.expiration as string, hostedLinkUrl: (j.hosted_link_url as string) ?? null };
  }

  /** Public tokens from finished Link sessions for a link token. */
  async finishedPublicTokens(linkToken: string): Promise<{ publicToken: string; institution: string | null }[]> {
    const j = await this.call("/link/token/get", { link_token: linkToken });
    const out: { publicToken: string; institution: string | null }[] = [];
    for (const s of j.link_sessions ?? []) {
      for (const r of s.results?.item_add_results ?? []) if (r.public_token) out.push({ publicToken: r.public_token, institution: r.institution?.name ?? null });
      if (s.on_success?.public_token) out.push({ publicToken: s.on_success.public_token, institution: s.on_success.metadata?.institution?.name ?? null });
    }
    return out;
  }

  async exchange(publicToken: string): Promise<{ accessToken: string; itemId: string }> {
    const j = await this.call("/item/public_token/exchange", { public_token: publicToken });
    return { accessToken: j.access_token, itemId: j.item_id };
  }

  /** Accounts, holdings and liabilities for an item. Products the institution doesn't support are skipped. */
  async pull(accessToken: string) {
    const accounts = await this.call("/accounts/get", { access_token: accessToken });
    let holdings: any = null,
      liabilities: any = null,
      institution: string | null = null;
    const soft = async (fn: () => Promise<any>) => {
      try {
        return await fn();
      } catch (e: any) {
        if (e.plaidCode && /PRODUCTS?_NOT|NO_INVESTMENT|NO_LIABILITY|NOT_SUPPORTED|ADDITIONAL_CONSENT|PRODUCT_NOT_READY/.test(e.plaidCode)) return null;
        throw e;
      }
    };
    if (accounts.accounts?.some((a: any) => a.type === "investment")) holdings = await soft(() => this.call("/investments/holdings/get", { access_token: accessToken }));
    if (accounts.accounts?.some((a: any) => a.type === "credit" || a.type === "loan")) liabilities = await soft(() => this.call("/liabilities/get", { access_token: accessToken }));
    const instId = accounts.item?.institution_id;
    if (instId) institution = (await soft(() => this.call("/institutions/get_by_id", { institution_id: instId, country_codes: ["US"] })))?.institution?.name ?? null;
    return { accounts: accounts.accounts ?? [], item: accounts.item ?? {}, holdings, liabilities, institution };
  }
}

// Plaid returns amounts as JSON numbers (dollars). Converted once, here, to integer cents.
const cents = (x: any) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 100) : null);
const RETIREMENT = /401|403|457|ira|roth|pension|retirement|sep|simple|keogh|tsp|thrift|profit sharing|rrsp|lira/i;

/** Proposals from what pull() returned. */
export function plaidToProposals(data: { accounts: any[]; holdings?: any; liabilities?: any; institution?: string | null; item?: any }, asOf: string): Proposal[] {
  const out: Proposal[] = [];
  const inst = data.institution ?? null;
  const holdingsBy = new Map<string, { name: string; cents: number }[]>();
  const secs = new Map<string, any>((data.holdings?.securities ?? []).map((s: any) => [s.security_id, s]));
  for (const h of data.holdings?.holdings ?? []) {
    const s = secs.get(h.security_id);
    const list = holdingsBy.get(h.account_id) ?? [];
    list.push({ name: s?.ticker_symbol || s?.name || "security", cents: cents(h.institution_value) ?? 0 });
    holdingsBy.set(h.account_id, list);
  }
  const liab = data.liabilities?.liabilities ?? {};
  const mortgageBy = new Map<string, any>((liab.mortgage ?? []).map((m: any) => [m.account_id, m]));
  for (const a of data.accounts) {
    const name = a.official_name || a.name || "Account";
    const bal = cents(a.balances?.current);
    const ref = `plaid:${data.item?.item_id ?? ""}:${a.account_id}`;
    const evidence = `Plaid: ${inst ?? "institution"} · ${name}${a.mask ? ` ••${a.mask}` : ""} · ${a.type}/${a.subtype ?? ""} · current balance ${a.balances?.current ?? "n/a"} ${a.balances?.iso_currency_code ?? ""}`.trim();
    if (a.type === "credit" || a.type === "loan") {
      const sub = String(a.subtype ?? "").toLowerCase();
      const kind = a.type === "credit" ? "credit_card" : sub === "mortgage" ? "mortgage" : sub === "student" ? "student_loan" : sub === "auto" ? "auto_loan" : sub === "home equity" ? "heloc" : "personal_loan";
      const m = mortgageBy.get(a.account_id);
      out.push({
        id: "",
        kind: "debt",
        data: { kind, creditor: inst ?? name, accountLast4: a.mask ?? null, balanceCents: bal == null ? null : Math.abs(bal), balanceAsOf: asOf, notes: [name !== inst ? name : null, m?.property_address ? `Property: ${[m.property_address.street, m.property_address.city, m.property_address.region].filter(Boolean).join(", ")}` : null, `Plaid account ${ref}`].filter(Boolean).join(". ") },
        confidence: 0.95,
        evidence,
      });
      continue;
    }
    const category = a.type === "investment" ? (RETIREMENT.test(`${a.subtype} ${name}`) ? "retirement" : "investment") : a.type === "depository" ? "bank" : "other";
    const hs = holdingsBy.get(a.account_id) ?? [];
    const top = [...hs].sort((x, y) => y.cents - x.cents).slice(0, 5);
    out.push({
      id: "",
      kind: "asset",
      data: {
        category,
        description: name,
        institution: inst,
        accountLast4: a.mask ?? null,
        valueCents: bal,
        valueAsOf: asOf,
        ownership: category === "retirement" ? "beneficiary_designation" : undefined,
        sourceRef: ref,
        notes: hs.length ? `${hs.length} holdings. Largest: ${top.map((t) => `${t.name} $${(t.cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`).join(", ")}` : null,
      },
      confidence: 0.95,
      evidence,
      note: category === "retirement" ? "Plaid doesn't report beneficiary designations; ask the custodian." : "Plaid doesn't report how the account is titled (joint, POD/TOD); confirm it.",
    });
  }
  for (const p of out) for (const k of Object.keys(p.data)) if (p.data[k] === undefined) delete p.data[k];
  return out;
}
