// Password-manager exports -> digital-asset proposals (service, web address, username).
//
// Formats recognised by their header row (or JSON shape):
//   1Password       CSV  Title, Url, Username, Password, OTPAuth, Favorite, Archived, Tags, Notes
//   Chrome / Edge   CSV  name, url, username, password[, note]
//   LastPass        CSV  url, username, password, totp, extra, name, grouping, fav
//   Bitwarden       CSV  folder, favorite, type, name, notes, fields, reprompt, login_uri, login_username, login_password, login_totp
//   Bitwarden       JSON {"encrypted": false, "items": [{type: 1, name, login: {username, password, uris: [{uri}]}}]}
//   iCloud Keychain CSV  Title, URL, Username, Password, Notes, OTPAuth (Passwords app / Safari export)
//   Firefox         CSV  url, username, password, httpRealm, formActionOrigin, guid, ...
// Anything else with a url/website and username/login column is read as a generic export.
//
// Passwords are dropped unless the firm opts in for this import AND ESTATE_DATA_KEY is set; then
// they are encrypted at once (crypto.ts) and only stored on the record if the proposal is accepted.
// Notes and one-time-password seeds are never kept.

import { parseCsv } from "../../clio_import/csv.ts";
import { EngineError } from "../../engine.ts";
import type { Proposal } from "./proposals.ts";
import { maybeSeal } from "./proposals.ts";

export type PwFormat = "1password" | "chrome" | "lastpass" | "bitwarden_csv" | "bitwarden_json" | "icloud" | "firefox" | "generic";
export const PW_FORMAT_LABELS: Record<PwFormat, string> = {
  "1password": "1Password",
  chrome: "Chrome or Edge",
  lastpass: "LastPass",
  bitwarden_csv: "Bitwarden (CSV)",
  bitwarden_json: "Bitwarden (JSON)",
  icloud: "iCloud Keychain / Apple Passwords",
  firefox: "Firefox",
  generic: "Password list",
};

interface Entry {
  title: string;
  url: string;
  username: string;
  password: string;
  line: number;
}

const has = (hs: string[], ...names: string[]) => names.every((n) => hs.includes(n));

export function detectFormat(text: string): PwFormat | null {
  const s = text.replace(/^﻿/, "").trimStart();
  if (s.startsWith("{")) return "bitwarden_json";
  const first = parseCsv(s.split(/\r?\n/, 1)[0] + "\n").headers.map((h) => h.trim().toLowerCase());
  if (has(first, "login_uri", "login_username")) return "bitwarden_csv";
  if (has(first, "url", "username", "password", "extra", "grouping")) return "lastpass";
  if (has(first, "url", "username", "password", "httprealm")) return "firefox";
  if (has(first, "title", "url", "username", "password", "otpauth") && first.includes("favorite")) return "1password";
  if (has(first, "title", "url", "username", "password")) return first.includes("archived") ? "1password" : "icloud";
  if (has(first, "name", "url", "username", "password")) return "chrome";
  const urlCol = first.find((h) => ["url", "website", "login_uri", "uri", "web site", "login url"].includes(h));
  const userCol = first.find((h) => ["username", "login", "user", "email", "login_username", "user name"].includes(h));
  return urlCol || userCol ? "generic" : null;
}

function entriesFromCsv(text: string, format: PwFormat): Entry[] {
  const t = parseCsv(text);
  const hs = t.headers.map((h) => h.trim().toLowerCase());
  const pick = (cells: string[], ...names: string[]) => {
    for (const n of names) {
      const i = hs.indexOf(n);
      if (i >= 0 && cells[i]?.trim()) return cells[i].trim();
    }
    return "";
  };
  const out: Entry[] = [];
  for (const r of t.rows) {
    const c = r.cells;
    if (format === "bitwarden_csv" && pick(c, "type") && pick(c, "type") !== "login") continue; // secure notes, cards, identities
    if (format === "lastpass" && /^https?:\/\/sn\/?$/i.test(pick(c, "url"))) continue; // LastPass secure notes
    out.push({
      title: pick(c, "title", "name"),
      url: pick(c, "url", "login_uri", "website", "uri", "web site", "login url"),
      username: pick(c, "username", "login_username", "login", "user", "email", "user name"),
      password: pick(c, "password", "login_password"),
      line: r.line,
    });
  }
  return out;
}

function entriesFromBitwardenJson(text: string): Entry[] {
  let j: any;
  try {
    j = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    throw new EngineError("This file isn't valid JSON");
  }
  if (j.encrypted) throw new EngineError("This Bitwarden export is encrypted. Export again choosing the unencrypted .json or .csv format.");
  if (!Array.isArray(j.items)) throw new EngineError("This JSON file isn't a Bitwarden export (no items list)");
  return j.items
    .filter((it: any) => it?.type === 1 && it.login)
    .map((it: any, i: number) => ({
      title: String(it.name ?? ""),
      url: String(it.login.uris?.[0]?.uri ?? ""),
      username: String(it.login.username ?? ""),
      password: String(it.login.password ?? ""),
      line: i + 1,
    }));
}

/** example.co.uk-safe enough: the host without www. and the registrable-looking last two labels. */
export function hostOf(url: string): string {
  let u = url.trim();
  if (!u) return "";
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = "https://" + u;
  try {
    const h = new URL(u).hostname.toLowerCase().replace(/^www\./, "");
    return h;
  } catch {
    return "";
  }
}
const baseDomain = (host: string) => {
  const parts = host.split(".");
  if (parts.length <= 2) return host;
  const two = parts.slice(-2).join(".");
  return /^(co|com|org|net|gov|ac)\.[a-z]{2}$/.test(two) ? parts.slice(-3).join(".") : two;
};

// [domain or host fragment, service name, category]
const KNOWN: [string, string, string][] = [
  ["mail.google.com", "Gmail", "email"], ["accounts.google.com", "Google account", "email"], ["gmail.com", "Gmail", "email"], ["photos.google.com", "Google Photos", "photos"], ["drive.google.com", "Google Drive", "cloud_storage"], ["google.com", "Google account", "email"],
  ["outlook.com", "Outlook.com", "email"], ["live.com", "Microsoft account", "email"], ["hotmail.com", "Hotmail", "email"], ["microsoft.com", "Microsoft account", "email"], ["onedrive.com", "OneDrive", "cloud_storage"], ["yahoo.com", "Yahoo Mail", "email"], ["aol.com", "AOL Mail", "email"], ["proton.me", "Proton Mail", "email"], ["protonmail.com", "Proton Mail", "email"], ["fastmail.com", "Fastmail", "email"], ["att.net", "AT&T Mail", "email"], ["cox.net", "Cox Mail", "email"],
  ["icloud.com", "iCloud", "cloud_storage"], ["appleid.apple.com", "Apple ID", "devices"], ["apple.com", "Apple ID", "devices"], ["dropbox.com", "Dropbox", "cloud_storage"], ["box.com", "Box", "cloud_storage"],
  ["facebook.com", "Facebook", "social_media"], ["instagram.com", "Instagram", "social_media"], ["twitter.com", "X (Twitter)", "social_media"], ["x.com", "X (Twitter)", "social_media"], ["linkedin.com", "LinkedIn", "social_media"], ["tiktok.com", "TikTok", "social_media"], ["snapchat.com", "Snapchat", "social_media"], ["pinterest.com", "Pinterest", "social_media"], ["reddit.com", "Reddit", "social_media"], ["nextdoor.com", "Nextdoor", "social_media"], ["threads.net", "Threads", "social_media"], ["youtube.com", "YouTube", "social_media"],
  ["flickr.com", "Flickr", "photos"], ["shutterfly.com", "Shutterfly", "photos"], ["smugmug.com", "SmugMug", "photos"], ["ancestry.com", "Ancestry", "subscriptions"],
  ["coinbase.com", "Coinbase", "crypto_wallet"], ["binance.us", "Binance.US", "crypto_wallet"], ["binance.com", "Binance", "crypto_wallet"], ["kraken.com", "Kraken", "crypto_wallet"], ["gemini.com", "Gemini", "crypto_wallet"], ["crypto.com", "Crypto.com", "crypto_wallet"], ["blockchain.com", "Blockchain.com", "crypto_wallet"], ["metamask.io", "MetaMask", "crypto_wallet"], ["ledger.com", "Ledger", "crypto_wallet"], ["robinhood.com", "Robinhood", "financial"],
  ["chase.com", "Chase", "financial"], ["bankofamerica.com", "Bank of America", "financial"], ["wellsfargo.com", "Wells Fargo", "financial"], ["citi.com", "Citi", "financial"], ["capitalone.com", "Capital One", "financial"], ["usbank.com", "U.S. Bank", "financial"], ["pnc.com", "PNC", "financial"], ["truist.com", "Truist", "financial"], ["discover.com", "Discover", "financial"], ["americanexpress.com", "American Express", "financial"], ["ally.com", "Ally Bank", "financial"], ["schwab.com", "Charles Schwab", "financial"], ["fidelity.com", "Fidelity", "financial"], ["vanguard.com", "Vanguard", "financial"], ["etrade.com", "E*TRADE", "financial"], ["edwardjones.com", "Edward Jones", "financial"], ["paypal.com", "PayPal", "financial"], ["venmo.com", "Venmo", "financial"], ["intrust.com", "INTRUST Bank", "financial"], ["intrustbank.com", "INTRUST Bank", "financial"], ["emprisebank.com", "Emprise Bank", "financial"], ["commercebank.com", "Commerce Bank", "financial"], ["capfed.com", "Capitol Federal", "financial"], ["equitybank.com", "Equity Bank", "financial"], ["meritrustcu.org", "Meritrust Credit Union", "financial"], ["navyfederal.org", "Navy Federal Credit Union", "financial"], ["usaa.com", "USAA", "financial"], ["sofi.com", "SoFi", "financial"], ["synchrony.com", "Synchrony", "financial"], ["irs.gov", "IRS online account", "financial"], ["ssa.gov", "my Social Security", "financial"], ["turbotax.intuit.com", "TurboTax", "financial"], ["mint.intuit.com", "Mint", "financial"], ["empower.com", "Empower", "financial"], ["personalcapital.com", "Empower (Personal Capital)", "financial"], ["monarchmoney.com", "Monarch Money", "financial"],
  ["amazon.com", "Amazon", "shopping"], ["ebay.com", "eBay", "shopping"], ["etsy.com", "Etsy", "shopping"], ["walmart.com", "Walmart", "shopping"], ["target.com", "Target", "shopping"], ["costco.com", "Costco", "shopping"], ["bestbuy.com", "Best Buy", "shopping"], ["chewy.com", "Chewy", "shopping"],
  ["netflix.com", "Netflix", "subscriptions"], ["hulu.com", "Hulu", "subscriptions"], ["spotify.com", "Spotify", "subscriptions"], ["disneyplus.com", "Disney+", "subscriptions"], ["max.com", "Max", "subscriptions"], ["hbomax.com", "Max", "subscriptions"], ["peacocktv.com", "Peacock", "subscriptions"], ["paramountplus.com", "Paramount+", "subscriptions"], ["siriusxm.com", "SiriusXM", "subscriptions"], ["nytimes.com", "New York Times", "subscriptions"], ["audible.com", "Audible", "subscriptions"], ["kansas.com", "The Wichita Eagle", "subscriptions"],
  ["godaddy.com", "GoDaddy", "domains_websites"], ["namecheap.com", "Namecheap", "domains_websites"], ["squarespace.com", "Squarespace", "domains_websites"], ["wix.com", "Wix", "domains_websites"], ["wordpress.com", "WordPress.com", "domains_websites"], ["bluehost.com", "Bluehost", "domains_websites"], ["cloudflare.com", "Cloudflare", "domains_websites"],
  ["steampowered.com", "Steam", "gaming"], ["epicgames.com", "Epic Games", "gaming"], ["xbox.com", "Xbox", "gaming"], ["playstation.com", "PlayStation", "gaming"], ["nintendo.com", "Nintendo", "gaming"], ["roblox.com", "Roblox", "gaming"], ["blizzard.com", "Blizzard", "gaming"],
  ["southwest.com", "Southwest Rapid Rewards", "loyalty_rewards"], ["delta.com", "Delta SkyMiles", "loyalty_rewards"], ["united.com", "United MileagePlus", "loyalty_rewards"], ["aa.com", "American AAdvantage", "loyalty_rewards"], ["marriott.com", "Marriott Bonvoy", "loyalty_rewards"], ["hilton.com", "Hilton Honors", "loyalty_rewards"], ["hyatt.com", "World of Hyatt", "loyalty_rewards"], ["ihg.com", "IHG One Rewards", "loyalty_rewards"],
  ["ring.com", "Ring", "devices"], ["nest.com", "Google Nest", "devices"], ["simplisafe.com", "SimpliSafe", "devices"], ["adt.com", "ADT", "devices"],
  ["1password.com", "1Password", "password_manager"], ["lastpass.com", "LastPass", "password_manager"], ["bitwarden.com", "Bitwarden", "password_manager"], ["dashlane.com", "Dashlane", "password_manager"],
  ["quickbooks.intuit.com", "QuickBooks", "business_accounts"], ["slack.com", "Slack", "business_accounts"], ["shopify.com", "Shopify", "business_accounts"], ["squareup.com", "Square", "business_accounts"], ["stripe.com", "Stripe", "business_accounts"], ["salesforce.com", "Salesforce", "business_accounts"], ["zoom.us", "Zoom", "business_accounts"],
  ["mychart", "MyChart patient portal", "health"], ["kp.org", "Kaiser Permanente", "health"], ["bcbsks.com", "Blue Cross Blue Shield of Kansas", "health"], ["humana.com", "Humana", "health"], ["aetna.com", "Aetna", "health"], ["cigna.com", "Cigna", "health"], ["uhc.com", "UnitedHealthcare", "health"], ["myuhc.com", "UnitedHealthcare", "health"], ["medicare.gov", "Medicare", "health"], ["cvs.com", "CVS", "health"], ["walgreens.com", "Walgreens", "health"],
];

/** Service name and digital-asset category for an entry. */
export function categorize(url: string, title = ""): { service: string; category: string } {
  const host = hostOf(url);
  for (const [frag, name, cat] of KNOWN) {
    if (frag.includes(".") ? host === frag || host.endsWith("." + frag) : host.includes(frag)) return { service: name, category: cat };
  }
  const t = `${host} ${title}`.toLowerCase();
  let category = "other";
  if (/bank|credit ?union|\bfcu\b|financial|invest|brokerage|securities|mortgage|loan|card\b|401k|retire|insurance/.test(t)) category = "financial";
  else if (/mail/.test(t)) category = "email";
  else if (/coin|crypto|wallet/.test(t)) category = "crypto_wallet";
  else if (/health|clinic|hospital|medical|pharmacy|patient|dental|chart/.test(t)) category = "health";
  else if (/rewards|loyalty|miles|airline|hotel/.test(t)) category = "loyalty_rewards";
  else if (/\.gov$/.test(host)) category = "financial";
  const fromHost = host ? baseDomain(host).split(".")[0] : "";
  const service = title.trim() || (fromHost ? fromHost[0].toUpperCase() + fromHost.slice(1) : "Unnamed account");
  return { service: service.slice(0, 200), category };
}

export interface PwImportResult {
  format: PwFormat;
  formatLabel: string;
  proposals: Proposal[];
  skipped: number;
  duplicatesMerged: number;
  passwordsKept: number;
  passwordsDropped: number;
}

/** Read an export and make one proposal per login (same site + username merged). */
export function passwordExportToProposals(text: string, opts: { keepPasswords?: boolean; ownerPersonId?: number | null; format?: PwFormat } = {}): PwImportResult {
  const format = opts.format ?? detectFormat(text);
  if (!format) throw new EngineError("This doesn't look like a password-manager export. Expected a CSV with url and username columns, or a Bitwarden .json export.");
  const entries = format === "bitwarden_json" ? entriesFromBitwardenJson(text) : entriesFromCsv(text, format);
  const seen = new Map<string, Proposal>();
  let skipped = 0,
    merged = 0,
    kept = 0,
    dropped = 0;
  for (const e of entries) {
    if (!e.url && !e.title) {
      skipped++;
      continue;
    }
    const host = hostOf(e.url);
    if (/^(localhost|127\.|192\.168\.|10\.)/.test(host)) {
      skipped++;
      continue;
    }
    const { service, category } = categorize(e.url, e.title && !/^https?:/i.test(e.title) ? e.title : "");
    const key = `${host ? baseDomain(host) : service.toLowerCase()}|${e.username.toLowerCase()}`;
    if (seen.has(key)) {
      merged++;
      continue;
    }
    const secretEnc = maybeSeal(e.password, !!opts.keepPasswords);
    if (secretEnc) kept++;
    else if (e.password) dropped++;
    seen.set(key, {
      id: "",
      kind: "digital",
      data: {
        category,
        service,
        url: e.url ? (host ? `https://${host}` : e.url).slice(0, 500) : null,
        username: e.username.slice(0, 200) || null,
        ownerPersonId: opts.ownerPersonId ?? null,
        instruction: "fiduciary_decides",
      },
      secretEnc,
      confidence: category === "other" ? 0.6 : 0.9,
      evidence: `${PW_FORMAT_LABELS[format]} export, entry ${e.line}: ${[e.title, host].filter(Boolean).join(" — ")}`,
    });
  }
  return { format, formatLabel: PW_FORMAT_LABELS[format], proposals: [...seen.values()], skipped, duplicatesMerged: merged, passwordsKept: kept, passwordsDropped: dropped };
}
