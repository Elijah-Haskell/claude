// Client files (households) and everything stored in them. Staff only; the client portal
// has its own routes (routes/portal.ts).

import { type Ctx, type Route, intParam } from "../../http.ts";
import { EngineError } from "../../engine.ts";
import { ENTITY_NAMES, type EntityName } from "../store.ts";
import { canStoreSecrets } from "../crypto.ts";
import * as S from "../schema.ts";
import { actorOf, estateFor, hid, hidden } from "./common.ts";

function entity(ctx: Ctx): EntityName {
  const e = ctx.params.entity as EntityName;
  if (!ENTITY_NAMES.includes(e)) throw new EngineError("Unknown kind of record", 404);
  return e;
}

export const coreRoutes: Route[] = [
  {
    method: "GET",
    path: "/estate/options",
    handler: () => ({
      statuses: S.HOUSEHOLD_STATUSES,
      personRoles: S.PERSON_ROLES,
      fiduciaryRoles: S.FIDUCIARY_ROLES,
      assetCategories: S.ASSET_CATEGORIES,
      ownership: S.OWNERSHIP,
      debtKinds: S.DEBT_KINDS,
      digitalCategories: S.DIGITAL_CATEGORIES,
      digitalInstructions: S.DIGITAL_INSTRUCTIONS,
      lifeEvents: S.LIFE_EVENTS,
      adminPaths: S.ADMIN_PATHS,
      draftTypes: S.DRAFT_TYPES,
      canStoreSecrets: canStoreSecrets(),
    }),
  },
  { method: "GET", path: "/estate/households", handler: (ctx) => estateFor(ctx).listHouseholds({ status: ctx.query.get("status") || undefined, q: ctx.query.get("q") || undefined, hiddenMatterIds: hidden(ctx) }) },
  { method: "POST", path: "/estate/households", handler: (ctx) => estateFor(ctx).createHousehold(ctx.body ?? {}, actorOf(ctx)) },
  { method: "GET", path: "/estate/households/:hid", handler: (ctx) => estateFor(ctx).bundle(hid(ctx)) },
  { method: "PATCH", path: "/estate/households/:hid", handler: (ctx) => estateFor(ctx).updateHousehold(hid(ctx), ctx.body ?? {}, actorOf(ctx)) },
  { method: "DELETE", path: "/estate/households/:hid", handler: (ctx) => estateFor(ctx).deleteHousehold(hid(ctx)) },
  { method: "GET", path: "/estate/households/:hid/access-log", handler: (ctx) => estateFor(ctx).accessLog(hid(ctx)) },
  { method: "PUT", path: "/estate/households/:hid/answers", handler: (ctx) => estateFor(ctx).setAnswers(hid(ctx), ctx.body?.values ?? {}, actorOf(ctx)) },

  { method: "GET", path: "/estate/households/:hid/:entity", handler: (ctx) => estateFor(ctx).list(hid(ctx), entity(ctx)) },
  { method: "POST", path: "/estate/households/:hid/:entity", handler: (ctx) => estateFor(ctx).create(hid(ctx), entity(ctx), ctx.body ?? {}, actorOf(ctx)) },
  { method: "PATCH", path: "/estate/households/:hid/:entity/:id", handler: (ctx) => estateFor(ctx).update(hid(ctx), entity(ctx), intParam(ctx, "id"), ctx.body ?? {}, actorOf(ctx)) },
  { method: "DELETE", path: "/estate/households/:hid/:entity/:id", handler: (ctx) => estateFor(ctx).remove(hid(ctx), entity(ctx), intParam(ctx, "id")) },
  {
    method: "POST",
    path: "/estate/households/:hid/:entity/:id/reveal",
    roles: ["admin", "attorney"],
    handler: (ctx) => estateFor(ctx).reveal(hid(ctx), entity(ctx), intParam(ctx, "id"), String(ctx.body?.field ?? ""), actorOf(ctx)),
  },
];
