// The questionnaire: the firm's questionnaire builder, the staff "Questionnaire" tab on a client
// file (answers, invite link, invite email, review reminders), and the client portal.
//
// Client portal routes (/estate/portal/...) are public: the client's link key travels in the
// X-Portal-Token header (the page keeps it in the URL fragment, so it never appears in server
// logs or Referer headers). Every portal route works only on the one client file the key opens;
// ids of rows in other files are refused (404). Wrong or expired keys and saves are rate-limited
// per address, like the intake forms (src/intake/forms.ts).

import { createHash } from "node:crypto";
import { type Ctx, type Route, intParam } from "../../http.ts";
import { EngineError } from "../../engine.ts";
import { ATTORNEYS } from "../../auth/access.ts";
import { documentsFor } from "../../documents/routes.ts";
import { readUpload } from "../../documents/transfer.ts";
import { queueEmail } from "../../email/outbox.ts";
import { loadConfig } from "../../email/settings.ts";
import { isValidAddress, textToHtml } from "../../email/mime.ts";
import type { Estate, Actor } from "../store.ts";
import { fullName, nowIso } from "../store.ts";
import * as Q from "../questionnaire.ts";
import { actorOf, estateFor, hid } from "./common.ts";

// ------------------------------------------------------------------ rate limits

export const PORTAL_LIMITS = { badPerTenMinutes: 20, writesPerTenMinutes: 600 };
const TEN_MIN = 600_000;

export function hashIp(ip: string | null | undefined) {
  return createHash("sha256").update(`lawdesk-estate-portal:${ip || "unknown"}`).digest("hex").slice(0, 32);
}
function hit(ctx: Ctx, outcome: "bad" | "write" | "limited") {
  ctx.db.prepare("INSERT INTO estate_portal_hits (ip_hash, at, outcome) VALUES (?, ?, ?)").run(hashIp(ipOf(ctx)), Date.now(), outcome);
}
function count(ctx: Ctx, outcome: string) {
  return (ctx.db.prepare("SELECT COUNT(*) AS n FROM estate_portal_hits WHERE ip_hash = ? AND outcome = ? AND at > ?").get(hashIp(ipOf(ctx)), outcome, Date.now() - TEN_MIN) as any).n as number;
}
const ipOf = (ctx: Ctx) => ctx.client?.ip ?? ctx.ip ?? null;

/** The client file the portal key opens, after the rate-limit checks. */
function portalHid(ctx: Ctx, write = false): number {
  ctx.db.prepare("DELETE FROM estate_portal_hits WHERE at < ?").run(Date.now() - 2 * TEN_MIN);
  if (count(ctx, "bad") >= PORTAL_LIMITS.badPerTenMinutes) {
    hit(ctx, "limited");
    throw new EngineError("Too many attempts from this connection. Please wait a few minutes and try again.", 429);
  }
  const h = ctx.req?.headers?.["x-portal-token"];
  const token = String((Array.isArray(h) ? h[0] : h) ?? "").trim();
  let id: number;
  try {
    if (!token || token.length > 100) throw new EngineError("This link has expired or is not valid. Ask the firm for a new one.", 404);
    id = estateFor(ctx).householdByToken(token);
  } catch (e) {
    hit(ctx, "bad");
    throw e;
  }
  if (write) {
    if (count(ctx, "write") >= PORTAL_LIMITS.writesPerTenMinutes) throw new EngineError("That's a lot of saving in a short time. Please wait a few minutes and try again.", 429);
    hit(ctx, "write");
  }
  return id;
}

const portalActor = (ctx: Ctx): Actor => ({ userId: null, viaPortal: true, ip: ipOf(ctx) });
const today = (ctx: Ctx) => ctx.engine.today();

function firmName(ctx: Ctx): string {
  try {
    return ((ctx.db.prepare("SELECT firm_name FROM billing_settings WHERE id = 1").get() as any)?.firm_name as string) || "";
  } catch {
    return "";
  }
}

/** First save from the portal moves an invited file to "Client filling in". */
function markStarted(est: Estate, id: number) {
  const h = est.household(id);
  if (h.status === "invited") est.updateHousehold(id, { status: "in_progress" }, { userId: null });
}

function portalView(ctx: Ctx, id: number) {
  const est = estateFor(ctx);
  const h = est.household(id);
  const v = Q.questionnaireView(est, id, Q.questionnaireFor(ctx.db, h), today(ctx), { portal: true });
  return { ...v, firmName: firmName(ctx), linkExpires: h.portalTokenExpires };
}

/** Log a portal visit at most once every 30 minutes per client file. */
function logOpen(ctx: Ctx, id: number) {
  const last = ctx.db.prepare("SELECT at FROM estate_access_log WHERE household_id = ? AND action = 'portal_open' ORDER BY id DESC LIMIT 1").get(id) as any;
  if (!last || Date.parse(last.at) < Date.now() - 30 * 60_000) estateFor(ctx).log(id, portalActor(ctx), "portal_open", `household:${id}`);
}

// ------------------------------------------------------------------ shared by staff and portal

function upload(ctx: Ctx, id: number, actor: Actor, byClient: boolean) {
  return (async () => {
    const est = estateFor(ctx);
    const docs = documentsFor(ctx);
    const { fields, file } = await readUpload(ctx.req as any, ctx.query, docs.maxBytes);
    let h = est.household(id);
    // Files live in the documents store, which files them under a matter. A client file without
    // one gets its own matter the first time something is uploaded.
    if (!h.matterId) {
      const m = ctx.engine.createMatter({ name: `${h.name}: estate plan`, description: "Opened for files the client uploaded through the estate-planning questionnaire." }, actor.userId);
      h = est.updateHousehold(id, { matterId: m }, actor);
    }
    const doc = docs.upload({ matterId: h.matterId, filename: file.filename, data: file.data, folder: "Client uploads", category: "Estate planning", onConflict: "rename", userId: actor.userId });
    const kind = /^[a-z_]{1,30}$/.test(fields.kind ?? "") ? fields.kind : "other";
    const title = String(fields.title || file.filename).trim().slice(0, 300) || file.filename;
    const clients = est.clients(id);
    const owner = Number(fields.owner);
    const item = est.create(id, "vault", { kind, title, documentId: doc.id, uploadedByClient: byClient, ownerPersonId: clients.some((c: any) => c.id === owner) ? owner : null, notes: byClient ? "Uploaded by the client through the questionnaire." : null }, actor);
    est.log(id, actor, byClient ? "portal_upload" : "upload", `vault:${item.id}`);
    if (byClient) markStarted(est, id);
    return { id: item.id, title: item.title, kind: item.kind, createdAt: item.createdAt };
  })();
}

/** The link the client opens. The key goes after # so browsers never send it to the server. */
export function portalUrl(ctx: Ctx, token: string) {
  return `${loadConfig(ctx.db).appUrl}/portal.html#${token}`;
}

function currentLink(ctx: Ctx, id: number) {
  const r = ctx.db.prepare("SELECT portal_token, portal_token_expires FROM estate_households WHERE id = ?").get(id) as any;
  if (!r?.portal_token) return null;
  return { url: portalUrl(ctx, r.portal_token), expires: r.portal_token_expires, expired: !!r.portal_token_expires && Date.parse(r.portal_token_expires) < Date.now() };
}

function linkDays(v: unknown) {
  const d = v == null || v === "" ? 30 : Number(v);
  if (!Number.isInteger(d) || d < 1 || d > 365) throw new EngineError("A link can last from 1 to 365 days");
  return d;
}

export function inviteText(firm: string, clientNames: string, url: string, expires: string, message?: string | null) {
  const until = new Date(expires).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Chicago" });
  return (
    `Dear ${clientNames},\n\n` +
    (message ? `${message.trim()}\n\n` : "") +
    `${firm || "Our firm"} has set up a secure questionnaire for your estate plan. It asks about your family, what you own, and your wishes, ` +
    `so we can prepare for our meeting. You can save and come back as often as you like.\n\n` +
    `Open your questionnaire:\n${url}\n\n` +
    `The link is personal to you; please don't forward it. It works until ${until}. If it stops working, just ask us for a new one.\n\n` +
    `If you have questions, reply to this email or call our office.`
  );
}

// ------------------------------------------------------------------ routes

const qid = (ctx: Ctx) => (ctx.params.qid === "builtin" ? null : intParam(ctx, "qid"));

export const portalRoutes: Route[] = [
  // ---- the client portal (public, keyed by X-Portal-Token)
  {
    method: "GET",
    path: "/estate/portal",
    public: true,
    handler: (ctx) => {
      const id = portalHid(ctx);
      logOpen(ctx, id);
      return portalView(ctx, id);
    },
  },
  {
    method: "PUT",
    path: "/estate/portal/answers",
    public: true,
    handler: (ctx) => {
      const id = portalHid(ctx, true);
      const est = estateFor(ctx);
      Q.saveAnswers(est, id, Q.questionnaireFor(ctx.db, est.household(id)), ctx.body?.values ?? {}, { actor: portalActor(ctx), today: today(ctx), portal: true });
      markStarted(est, id);
      return portalView(ctx, id);
    },
  },
  {
    method: "POST",
    path: "/estate/portal/groups/:key",
    public: true,
    handler: (ctx) => {
      const id = portalHid(ctx, true);
      const est = estateFor(ctx);
      Q.addGroupItem(est, id, Q.questionnaireFor(ctx.db, est.household(id)), ctx.params.key, ctx.body?.clientId ?? null, ctx.body?.item, { actor: portalActor(ctx), today: today(ctx), portal: true });
      markStarted(est, id);
      return portalView(ctx, id);
    },
  },
  {
    method: "PATCH",
    path: "/estate/portal/groups/:key/:id",
    public: true,
    handler: (ctx) => {
      const id = portalHid(ctx, true);
      const est = estateFor(ctx);
      Q.updateGroupItem(est, id, Q.questionnaireFor(ctx.db, est.household(id)), ctx.params.key, intParam(ctx, "id"), ctx.body?.item, { actor: portalActor(ctx), today: today(ctx), portal: true });
      markStarted(est, id);
      return portalView(ctx, id);
    },
  },
  {
    method: "DELETE",
    path: "/estate/portal/groups/:key/:id",
    public: true,
    handler: (ctx) => {
      const id = portalHid(ctx, true);
      const est = estateFor(ctx);
      Q.removeGroupItem(est, id, Q.questionnaireFor(ctx.db, est.household(id)), ctx.params.key, intParam(ctx, "id"), { actor: portalActor(ctx), today: today(ctx), portal: true });
      return portalView(ctx, id);
    },
  },
  {
    method: "POST",
    path: "/estate/portal/upload",
    public: true,
    raw: true,
    handler: async (ctx) => {
      const id = portalHid(ctx, true);
      await upload(ctx, id, portalActor(ctx), true);
      return portalView(ctx, id);
    },
  },
  {
    method: "POST",
    path: "/estate/portal/submit",
    public: true,
    handler: (ctx) => {
      const id = portalHid(ctx, true);
      const est = estateFor(ctx);
      const h = est.household(id);
      const status = ["invited", "in_progress", "submitted"].includes(h.status) ? "submitted" : h.status;
      est.updateHousehold(id, { status }, { userId: null });
      ctx.db.prepare("UPDATE estate_households SET submitted_at = ? WHERE id = ?").run(nowIso(), id);
      est.log(id, portalActor(ctx), "portal_submit", `household:${id}`);
      return portalView(ctx, id);
    },
  },

  // ---- the firm's questionnaires
  { method: "GET", path: "/estate/questionnaires", handler: (ctx) => Q.listQuestionnaires(ctx.db) },
  { method: "GET", path: "/estate/questionnaires/meta", handler: () => ({ facts: Q.FACTS, types: Q.QTYPES, personFields: Q.PERSON_FIELDS }) },
  { method: "GET", path: "/estate/questionnaires/:qid", handler: (ctx) => Q.getQuestionnaire(ctx.db, qid(ctx)) },
  { method: "POST", path: "/estate/questionnaires", handler: (ctx) => Q.createQuestionnaire(ctx.db, { name: ctx.body?.name, copyOf: ctx.body?.copyOf === "builtin" || ctx.body?.copyOf == null ? null : Number(ctx.body.copyOf) }) },
  { method: "PATCH", path: "/estate/questionnaires/:qid", handler: (ctx) => Q.updateQuestionnaire(ctx.db, intParam(ctx, "qid"), ctx.body ?? {}) },
  { method: "DELETE", path: "/estate/questionnaires/:qid", handler: (ctx) => Q.deleteQuestionnaire(ctx.db, intParam(ctx, "qid")) },
  { method: "GET", path: "/estate/reviews-due", handler: (ctx) => Q.reviewsDue(ctx.db, today(ctx), Number(ctx.query.get("days") ?? 30) || 30) },

  // ---- the "Questionnaire" tab on a client file
  {
    method: "GET",
    path: "/estate/households/:hid/questionnaire",
    handler: (ctx) => {
      const id = hid(ctx);
      const est = estateFor(ctx);
      const v = Q.questionnaireView(est, id, Q.questionnaireFor(ctx.db, est.household(id)), today(ctx));
      const log = ctx.db.prepare("SELECT action, at FROM estate_access_log WHERE household_id = ? AND via_portal = 1 ORDER BY id DESC LIMIT 1").get(id) as any;
      const invite = ctx.db.prepare("SELECT at FROM estate_access_log WHERE household_id = ? AND action = 'invite_sent' ORDER BY id DESC LIMIT 1").get(id) as any;
      return { ...v, lastPortalActivity: log ? { action: log.action, at: log.at } : null, lastInviteAt: invite?.at ?? null };
    },
  },
  {
    method: "PUT",
    path: "/estate/households/:hid/questionnaire/answers",
    handler: (ctx) => {
      const id = hid(ctx);
      const est = estateFor(ctx);
      return Q.saveAnswers(est, id, Q.questionnaireFor(ctx.db, est.household(id)), ctx.body?.values ?? {}, { actor: actorOf(ctx), today: today(ctx) });
    },
  },
  {
    method: "POST",
    path: "/estate/households/:hid/questionnaire/groups/:key",
    handler: (ctx) => {
      const id = hid(ctx);
      const est = estateFor(ctx);
      return Q.addGroupItem(est, id, Q.questionnaireFor(ctx.db, est.household(id)), ctx.params.key, ctx.body?.clientId ?? null, ctx.body?.item, { actor: actorOf(ctx), today: today(ctx) });
    },
  },
  {
    method: "PATCH",
    path: "/estate/households/:hid/questionnaire/groups/:key/:id",
    handler: (ctx) => {
      const id = hid(ctx);
      const est = estateFor(ctx);
      return Q.updateGroupItem(est, id, Q.questionnaireFor(ctx.db, est.household(id)), ctx.params.key, intParam(ctx, "id"), ctx.body?.item, { actor: actorOf(ctx), today: today(ctx) });
    },
  },
  {
    method: "DELETE",
    path: "/estate/households/:hid/questionnaire/groups/:key/:id",
    handler: (ctx) => {
      const id = hid(ctx);
      const est = estateFor(ctx);
      return Q.removeGroupItem(est, id, Q.questionnaireFor(ctx.db, est.household(id)), ctx.params.key, intParam(ctx, "id"), { actor: actorOf(ctx), today: today(ctx) });
    },
  },
  {
    method: "POST",
    path: "/estate/households/:hid/questionnaire/upload",
    raw: true,
    handler: (ctx) => upload(ctx, hid(ctx), actorOf(ctx), false),
  },
  {
    method: "PUT",
    path: "/estate/households/:hid/questionnaire/choice",
    handler: (ctx) => {
      const id = hid(ctx);
      const v = ctx.body?.questionnaireId;
      const qId = v == null || v === "" || v === "builtin" ? null : Number(v);
      if (qId != null) Q.getQuestionnaire(ctx.db, qId);
      ctx.db.prepare("UPDATE estate_households SET questionnaire_id = ?, updated_at = ? WHERE id = ?").run(qId, nowIso(), id);
      return { ok: true };
    },
  },
  {
    method: "PUT",
    path: "/estate/households/:hid/review",
    handler: (ctx) => {
      const id = hid(ctx);
      return Q.setReview(estateFor(ctx), id, String(ctx.body?.frequency ?? ""), today(ctx), ctx.body?.nextReviewOn ?? null);
    },
  },
  // The invite link. Reading it back is for attorneys and admins; anyone on staff can make a new one.
  { method: "GET", path: "/estate/households/:hid/portal-link", roles: ATTORNEYS, handler: (ctx) => currentLink(ctx, hid(ctx)) },
  {
    method: "POST",
    path: "/estate/households/:hid/portal-link",
    handler: (ctx) => {
      const id = hid(ctx);
      const est = estateFor(ctx);
      const { token, expires } = est.newPortalToken(id, linkDays(ctx.body?.days));
      est.log(id, actorOf(ctx), "portal_link_created", `household:${id}`);
      return { url: portalUrl(ctx, token), expires, expired: false };
    },
  },
  {
    method: "DELETE",
    path: "/estate/households/:hid/portal-link",
    handler: (ctx) => {
      const id = hid(ctx);
      ctx.db.prepare("UPDATE estate_households SET portal_token = NULL, portal_token_expires = NULL, updated_at = ? WHERE id = ?").run(nowIso(), id);
      estateFor(ctx).log(id, actorOf(ctx), "portal_link_revoked", `household:${id}`);
      return { ok: true };
    },
  },
  {
    method: "POST",
    path: "/estate/households/:hid/portal-invite",
    handler: (ctx) => {
      const id = hid(ctx);
      const est = estateFor(ctx);
      const clients = est.clients(id);
      const to = (Array.isArray(ctx.body?.to) ? ctx.body.to : clients.map((c: any) => c.email)).filter(Boolean).map((s: unknown) => String(s).trim());
      if (!to.length) throw new EngineError("Add the client's email address first (Family & fiduciaries, or the About you section)");
      for (const a of to) if (!isValidAddress(a)) throw new EngineError(`${a} isn't a valid email address`);
      // A fresh link every time: the token is stored only as the current key, and the old one stops working.
      const { token, expires } = est.newPortalToken(id, linkDays(ctx.body?.days));
      const url = portalUrl(ctx, token);
      const names = clients.map((c: any) => c.firstName || fullName(c)).filter(Boolean).join(" and ") || "client";
      const firm = firmName(ctx);
      const text = inviteText(firm, names, url, expires, ctx.body?.message ? String(ctx.body.message).slice(0, 3000) : null);
      const h = est.household(id);
      const subject = String(ctx.body?.subject ?? "").trim() || `Your estate planning questionnaire${firm ? " from " + firm : ""}`;
      const q = queueEmail(ctx.db, { kind: "estate_portal_invite", to: to.map((address: string) => ({ name: fullName(clients.find((c: any) => c.email === address)) || null, address })), subject, text, html: textToHtml(text), matterId: h.matterId ?? null, userId: ctx.userId, sensitive: true });
      est.log(id, actorOf(ctx), "invite_sent", `household:${id}`);
      if (h.status === "invited" || !h.status) est.touch(id);
      return { queued: q.id, to, url, expires };
    },
  },
];
