// Routes for estate administration and the adaptive timeline. Every route checks the client
// file's matter restriction through hid(). Waiving or marking a deadline "not applicable" and
// deleting ledger entries are for attorneys (and admins); staff may record events, mark items done
// and keep the books.

import { type Ctx, type Route, intParam } from "../../http.ts";
import { EngineError } from "../../engine.ts";
import { ATTORNEYS, roleOf } from "../../auth/access.ts";
import { Administration, OTHER_TRIGGERS } from "../administration.ts";
import { actorOf, hid } from "./common.ts";

const adm = (ctx: Ctx) => new Administration(ctx.db, ctx.engine);
const today = (ctx: Ctx) => ctx.engine.today();
const aid = (ctx: Ctx) => intParam(ctx, "aid");

/** Attorneys and admins only. With no sign-in tables (a module's own tests) nothing is restricted. */
function attorneyOnly(ctx: Ctx, what: string) {
  const role = ctx.role ?? roleOf(ctx.db, ctx.userId);
  if (role && !ATTORNEYS.includes(role as any)) throw new EngineError(`Only an attorney can ${what}`, 403);
}

export const administrationRoutes: Route[] = [
  // ---------------------------------------------------------------- timeline
  {
    method: "GET",
    path: "/estate/households/:hid/timeline",
    // { items: [...], administrations: [...] }. Projected items and unverified notes only with ?all=1.
    handler: (ctx) => adm(ctx).timeline(hid(ctx), today(ctx), actorOf(ctx), { all: ctx.query.get("all") === "1" }),
  },
  {
    method: "POST",
    path: "/estate/households/:hid/timeline/what-if",
    // Body { administrationId, events: [{ kind, date, label? }] }. Nothing is saved.
    handler: (ctx) => adm(ctx).whatIf(hid(ctx), today(ctx), ctx.body ?? {}),
  },
  {
    method: "POST",
    path: "/estate/households/:hid/timeline/calendar",
    // Body { ids?: number[] }: every open dated deadline (or just these) onto the firm calendar.
    handler: (ctx) => adm(ctx).addToCalendar(hid(ctx), actorOf(ctx), today(ctx), Array.isArray(ctx.body?.ids) ? ctx.body.ids.map(Number) : null),
  },
  {
    method: "POST",
    path: "/estate/households/:hid/timeline/:id/status",
    handler: (ctx) => {
      const s = ctx.body?.status;
      if (s === "waived" || s === "not_applicable") attorneyOnly(ctx, "waive a deadline or mark it not applicable");
      return adm(ctx).setStatus(hid(ctx), intParam(ctx, "id"), ctx.body ?? {}, actorOf(ctx), today(ctx));
    },
  },
  { method: "POST", path: "/estate/households/:hid/timeline/:id/task", handler: (ctx) => adm(ctx).addTask(hid(ctx), intParam(ctx, "id"), actorOf(ctx), today(ctx)) },

  // ---------------------------------------------------------------- administrations
  {
    method: "GET",
    path: "/estate/households/:hid/administrations",
    handler: (ctx) => {
      const id = hid(ctx);
      const a = adm(ctx);
      a.sync(id, today(ctx), actorOf(ctx));
      const b = a.est.bundle(id);
      return { administrations: a.admins(id).map((r) => a.adminOut(r, b)), otherTriggers: OTHER_TRIGGERS };
    },
  },
  { method: "POST", path: "/estate/households/:hid/administrations", handler: (ctx) => adm(ctx).start(hid(ctx), ctx.body ?? {}, actorOf(ctx), today(ctx)) },
  { method: "GET", path: "/estate/households/:hid/administrations/:aid", handler: (ctx) => adm(ctx).detail(hid(ctx), aid(ctx), today(ctx)) },
  { method: "PATCH", path: "/estate/households/:hid/administrations/:aid", handler: (ctx) => adm(ctx).updateAdmin(hid(ctx), aid(ctx), ctx.body ?? {}, actorOf(ctx), today(ctx)) },
  { method: "GET", path: "/estate/households/:hid/administrations/:aid/suggestion", handler: (ctx) => adm(ctx).suggestPath(hid(ctx), aid(ctx)) },

  // ---------------------------------------------------------------- events
  { method: "GET", path: "/estate/households/:hid/events", handler: (ctx) => adm(ctx).events(hid(ctx)) },
  { method: "POST", path: "/estate/households/:hid/events", handler: (ctx) => adm(ctx).recordEvent(hid(ctx), ctx.body ?? {}, actorOf(ctx), today(ctx)) },
  { method: "PATCH", path: "/estate/households/:hid/events/:id", handler: (ctx) => adm(ctx).updateEvent(hid(ctx), intParam(ctx, "id"), ctx.body ?? {}, actorOf(ctx), today(ctx)) },
  { method: "DELETE", path: "/estate/households/:hid/events/:id", handler: (ctx) => adm(ctx).deleteEvent(hid(ctx), intParam(ctx, "id"), actorOf(ctx), today(ctx)) },

  // ---------------------------------------------------------------- ledger
  { method: "GET", path: "/estate/households/:hid/administrations/:aid/ledger", handler: (ctx) => adm(ctx).claimsWithBar(hid(ctx), aid(ctx), today(ctx)) },
  { method: "POST", path: "/estate/households/:hid/administrations/:aid/ledger", handler: (ctx) => adm(ctx).addLedger(hid(ctx), aid(ctx), ctx.body ?? {}, actorOf(ctx), today(ctx)) },
  { method: "PATCH", path: "/estate/households/:hid/administrations/:aid/ledger/:id", handler: (ctx) => adm(ctx).updateLedger(hid(ctx), aid(ctx), intParam(ctx, "id"), ctx.body ?? {}, actorOf(ctx)) },
  {
    method: "DELETE",
    path: "/estate/households/:hid/administrations/:aid/ledger/:id",
    handler: (ctx) => {
      attorneyOnly(ctx, "delete a ledger entry");
      return adm(ctx).deleteLedger(hid(ctx), aid(ctx), intParam(ctx, "id"), actorOf(ctx));
    },
  },
  { method: "GET", path: "/estate/households/:hid/administrations/:aid/distribution", handler: (ctx) => adm(ctx).distribution(hid(ctx), aid(ctx), today(ctx)) },
];
