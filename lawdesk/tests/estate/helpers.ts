// Shared set-up for estate tests: an in-memory database with every module's tables, a fixed
// "today", a data key for secrets, a firm attorney and one married-couple client file.
import { openDb } from "../../src/db.ts";
import { Engine } from "../../src/engine.ts";
import { modules } from "../../src/modules.ts";
import { matchPath, type Route } from "../../src/http.ts";
import { Estate } from "../../src/estate/store.ts";
import { setDataKey } from "../../src/estate/crypto.ts";
import { routes } from "../../src/estate/routes.ts";

export const TODAY = "2026-12-08";

export function setup() {
  setDataKey("test-key-not-secret");
  const db = openDb();
  for (const m of modules) if (m.schema) db.exec(m.schema);
  const engine = new Engine(db, { today: () => TODAY });
  const est = new Estate(db);
  const jordan = engine.addUser("Jordan Ellis", "attorney", "jordan@example.test");
  const actor = { userId: jordan };
  const h = est.createHousehold(
    {
      name: "Robert and Linda Hayes",
      clients: [
        { firstName: "Robert", lastName: "Hayes", dob: "1958-04-02", maritalStatus: "married", marriageDate: "1984-06-16" },
        { firstName: "Linda", lastName: "Hayes", dob: "1960-09-21", maritalStatus: "married", marriageDate: "1984-06-16" },
      ],
    },
    actor,
  );
  const [robert, linda] = est.clients(h.id);
  return { db, engine, est, jordan, actor, h, robert, linda };
}

/** Call a route the way the server would, without HTTP (no permission layer). */
export async function call(db: any, engine: any, method: string, path: string, body: any = {}, userId: number | null = null) {
  const url = new URL("http://x" + path);
  for (const r of routes as Route[]) {
    const params = matchPath(r.path, url.pathname);
    if (params && r.method === method) return r.handler({ db, engine, params, query: url.searchParams, body, userId } as any);
  }
  throw new Error(`No route ${method} ${path}`);
}
