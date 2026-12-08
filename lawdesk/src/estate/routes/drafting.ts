// Routes for Kansas document drafting on a client file. Staff only (never the client portal):
// drafts reach a client only after an attorney approves them (Kansas UPL). Approval and
// returning a draft to "draft" are for attorneys and administrators.

import { type Ctx, type Route, intParam } from "../../http.ts";
import { ATTORNEYS, STAFF } from "../../auth/access.ts";
import { documentsFor } from "../../documents/routes.ts";
import { fileResponse } from "../../documents/transfer.ts";
import { Drafting } from "../drafting/service.ts";
import { actorOf, hid } from "./common.ts";

const services = new WeakMap<object, Drafting>();
export function draftingFor(ctx: Pick<Ctx, "db" | "engine">): Drafting {
  let d = services.get(ctx.db);
  if (!d) services.set(ctx.db, (d = new Drafting(ctx.db, { today: () => ctx.engine?.today?.() ?? new Date().toISOString().slice(0, 10) })));
  return d;
}

const base = "/estate/households/:hid";
export const draftingRoutes: Route[] = [
  { method: "GET", path: `${base}/drafting`, roles: STAFF, handler: (ctx) => ({ types: draftingFor(ctx).catalog(), drafts: draftingFor(ctx).list(hid(ctx)) }) },
  {
    method: "GET",
    path: `${base}/drafting/check`,
    roles: STAFF,
    handler: (ctx) => draftingFor(ctx).check(hid(ctx), Number(ctx.query.get("personId")), { poaEffective: (ctx.query.get("poaEffective") as any) || undefined }),
  },
  { method: "POST", path: `${base}/drafts`, roles: STAFF, handler: (ctx) => draftingFor(ctx).generate(hid(ctx), ctx.body ?? {}, actorOf(ctx)) },
  { method: "GET", path: `${base}/drafts/:id`, roles: STAFF, handler: (ctx) => draftingFor(ctx).get(hid(ctx), intParam(ctx, "id")) },
  { method: "DELETE", path: `${base}/drafts/:id`, roles: STAFF, handler: (ctx) => draftingFor(ctx).remove(hid(ctx), intParam(ctx, "id"), actorOf(ctx)) },
  { method: "POST", path: `${base}/drafts/:id/regenerate`, roles: STAFF, handler: (ctx) => draftingFor(ctx).regenerate(hid(ctx), intParam(ctx, "id"), actorOf(ctx)) },
  { method: "POST", path: `${base}/drafts/:id/approve`, roles: ATTORNEYS, handler: (ctx) => draftingFor(ctx).approve(hid(ctx), intParam(ctx, "id"), actorOf(ctx), ctx.body ?? {}) },
  { method: "POST", path: `${base}/drafts/:id/status`, roles: STAFF, handler: (ctx) => draftingFor(ctx).setStatus(hid(ctx), intParam(ctx, "id"), String(ctx.body?.status ?? ""), actorOf(ctx)) },
  { method: "PATCH", path: `${base}/drafts/:id/execution`, roles: STAFF, handler: (ctx) => draftingFor(ctx).updateExecution(hid(ctx), intParam(ctx, "id"), ctx.body ?? {}, actorOf(ctx)) },
  {
    method: "POST",
    path: `${base}/drafts/:id/save`,
    roles: STAFF,
    handler: (ctx) => draftingFor(ctx).saveToDocuments(hid(ctx), intParam(ctx, "id"), actorOf(ctx), { docs: documentsFor(ctx), engine: ctx.engine }, { html: !!ctx.body?.html }),
  },
  { method: "GET", path: `${base}/drafts/:id/docx`, roles: STAFF, handler: (ctx) => fileResponse(draftingFor(ctx).docx(hid(ctx), intParam(ctx, "id")), false) },
  { method: "GET", path: `${base}/drafts/:id/html`, roles: STAFF, handler: (ctx) => fileResponse(draftingFor(ctx).html(hid(ctx), intParam(ctx, "id")), false) },
];
