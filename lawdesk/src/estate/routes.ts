// Every estate-suite route. Each area keeps its routes in src/estate/routes/<area>.ts.
// Order matters: specific paths must come before the generic /:entity routes in core.ts.

import type { Route } from "../http.ts";
import { coreRoutes } from "./routes/core.ts";
import { portalRoutes } from "./routes/portal.ts";
import { acquisitionRoutes } from "./routes/acquisition.ts";
import { draftingRoutes } from "./routes/drafting.ts";
import { administrationRoutes } from "./routes/administration.ts";
import { syncRoutes } from "./routes/sync.ts";

export const routes: Route[] = [...portalRoutes, ...acquisitionRoutes, ...draftingRoutes, ...administrationRoutes, ...syncRoutes, ...coreRoutes];
