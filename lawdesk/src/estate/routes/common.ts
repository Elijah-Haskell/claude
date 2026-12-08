// Helpers every estate route file uses: the store for a request, the actor, and the
// matter-level permission check (a client file linked to a restricted matter is restricted too).

import { type Ctx, intParam } from "../../http.ts";
import { assertCanSeeMatter, hiddenMatterIds } from "../../auth/access.ts";
import { Estate, type Actor } from "../store.ts";

const stores = new WeakMap<object, Estate>();
export function estateFor(ctx: Pick<Ctx, "db">): Estate {
  let e = stores.get(ctx.db);
  if (!e) stores.set(ctx.db, (e = new Estate(ctx.db)));
  return e;
}

export const actorOf = (ctx: Ctx): Actor => ({ userId: ctx.userId ?? null, viaPortal: false, ip: ctx.client?.ip ?? ctx.ip ?? null });

/** The household id from the path, after checking the caller may see it. */
export function hid(ctx: Ctx, name = "hid"): number {
  const id = intParam(ctx, name);
  const h = estateFor(ctx).household(id);
  assertCanSeeMatter(ctx.db, ctx.userId, h.matterId);
  return id;
}

export const hidden = (ctx: Ctx) => hiddenMatterIds(ctx.db, ctx.userId);
