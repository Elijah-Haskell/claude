// The Clio request layer for sync: reads, creates and updates (the import client in
// src/clio_import/api.ts only reads). It reuses that module's OAuth client and encrypted token
// store, so the firm connects to Clio once for both the import and the sync.
//
//   rate limit   a token bucket of 50 requests a minute (Clio's documented peak-hours default,
//                per access token), and on 429 it waits Retry-After seconds and tries again
//   paging       limit=200 and order=id(asc), then follow meta.paging.next until it is absent
//   ETags        updates send If-Match with the etag we last read; 412 means Clio's copy changed
//   tokens       a 401 refreshes the access token once (refresh tokens don't expire)

import type { DB } from "../../db.ts";
import { ClioClient, ClioApiError, type ClioConfig, type FetchFn } from "../../clio_import/api.ts";

export interface HttpDeps {
  fetch?: FetchFn;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export class SyncHttpError extends Error {
  status: number;
  body: any;
  constructor(message: string, status: number, body: any = null) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/** A plain token bucket: `capacity` requests, refilled evenly over `perMs`. */
export class TokenBucket {
  capacity: number;
  perMs: number;
  tokens: number;
  last: number;
  constructor(capacity = 50, perMs = 60_000, now = 0) {
    this.capacity = capacity;
    this.perMs = perMs;
    this.tokens = capacity;
    this.last = now;
  }
  private refill(now: number) {
    if (now > this.last) {
      this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) * this.capacity) / this.perMs);
      this.last = now;
    }
  }
  /** How long to wait before the next request may go (0 = now). Takes the token when it returns 0. */
  take(now: number): number {
    this.refill(now);
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return 0;
    }
    return Math.ceil(((1 - this.tokens) * this.perMs) / this.capacity);
  }
  /** After a 429: nothing more until `until`. */
  drainUntil(until: number) {
    this.tokens = 0;
    this.last = until;
  }
}

export interface ClioResponse {
  status: number;
  data: any;
  json: any;
  etag: string | null;
}

export class ClioHttp {
  cfg: ClioConfig;
  auth: ClioClient;
  bucket: TokenBucket;
  private fetch: FetchFn;
  private sleep: (ms: number) => Promise<void>;
  now: () => number;
  requests = 0;
  /** Milliseconds spent waiting for the rate limit (tests read it). */
  waited = 0;

  constructor(db: DB, cfg: ClioConfig, deps: HttpDeps = {}) {
    this.cfg = cfg;
    this.fetch = deps.fetch ?? ((url, init) => fetch(url, init as RequestInit) as any);
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = deps.now ?? (() => Date.now());
    this.auth = new ClioClient(db, cfg, { fetch: this.fetch, sleep: this.sleep, now: this.now });
    this.bucket = new TokenBucket(50, 60_000, this.now());
  }

  connected() {
    try {
      return !!this.auth.tokens.get();
    } catch {
      return false;
    }
  }

  url(path: string, query?: Record<string, string | number | undefined | null>) {
    const u = path.startsWith("http") ? new URL(path) : new URL(`${this.cfg.host}/api/v4${path}`);
    for (const [k, v] of Object.entries(query ?? {})) if (v != null && v !== "") u.searchParams.set(k, String(v));
    return u.toString();
  }

  private async pace() {
    for (;;) {
      const wait = this.bucket.take(this.now());
      if (!wait) return;
      this.waited += wait;
      await this.sleep(wait);
    }
  }

  async request(method: string, path: string, opts: { query?: Record<string, any>; body?: any; ifMatch?: string | null } = {}): Promise<ClioResponse> {
    const url = this.url(path, opts.query);
    if (!url.startsWith(this.cfg.host + "/")) throw new SyncHttpError("Refusing to send the Clio token to another site", 400);
    let refreshed = false;
    let tries429 = 0;
    let tries5xx = 0;
    for (;;) {
      let tok = this.auth.tokens.get();
      if (!tok) throw new SyncHttpError("Not connected to Clio", 401);
      if (tok.expiresAt != null && tok.expiresAt - this.now() < 60_000 && !refreshed) {
        tok = { ...tok, ...(await this.auth.refresh()) };
        refreshed = true;
      }
      await this.pace();
      this.requests++;
      const headers: Record<string, string> = { Authorization: `Bearer ${tok.accessToken}`, Accept: "application/json" };
      if (opts.body !== undefined) headers["Content-Type"] = "application/json";
      if (opts.ifMatch) headers["If-Match"] = opts.ifMatch;
      let res;
      try {
        res = await this.fetch(url, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
      } catch (e: any) {
        if (++tries5xx > 3) throw new SyncHttpError(`Can't reach Clio (${e?.message ?? e})`, 502);
        await this.sleep(2 ** tries5xx * 1000);
        continue;
      }
      if (res.status === 429) {
        if (++tries429 > 6) throw new SyncHttpError("Clio kept saying too many requests; try again later", 429);
        const ra = Number(res.headers.get("Retry-After"));
        const ms = (Number.isFinite(ra) && ra > 0 ? ra : 60) * 1000;
        this.bucket.drainUntil(this.now() + ms);
        this.waited += ms;
        await this.sleep(ms);
        continue;
      }
      if (res.status === 401 && !refreshed) {
        await this.auth.refresh();
        refreshed = true;
        continue;
      }
      if (res.status >= 500) {
        if (++tries5xx > 3) throw new SyncHttpError(`Clio had a problem (HTTP ${res.status})`, 502);
        await this.sleep(2 ** tries5xx * 1000);
        continue;
      }
      const text = await res.text();
      let json: any = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      const etag = res.headers.get("ETag") ?? json?.data?.etag ?? null;
      if (res.status >= 200 && res.status < 300) return { status: res.status, data: json?.data ?? null, json, etag };
      const msg = json?.error?.message ?? json?.message ?? `HTTP ${res.status}`;
      if (res.status === 412) throw new SyncHttpError("Clio's copy changed since we read it", 412, json);
      if (res.status === 404) throw new SyncHttpError(`Clio has no such record (${path})`, 404, json);
      if (res.status === 401) throw new SyncHttpError("Clio no longer accepts this connection; connect again", 401, json);
      throw new SyncHttpError(`Clio refused the request: ${msg}`, res.status, json);
    }
  }

  get(path: string, query?: Record<string, any>) {
    return this.request("GET", path, { query });
  }

  /** Every record of an index endpoint, following Clio's cursor pages (200 at a time). */
  async all(path: string, query: Record<string, any> = {}): Promise<any[]> {
    const out: any[] = [];
    let next: string | null = this.url(path, { limit: 200, order: "id(asc)", ...query });
    let pages = 0;
    while (next) {
      const r = await this.request("GET", next);
      out.push(...(Array.isArray(r.data) ? r.data : []));
      next = r.json?.meta?.paging?.next ?? null;
      if (++pages > 500) throw new SyncHttpError("Too many pages from Clio", 502);
    }
    return out;
  }

  /** The second step of Clio's document upload: PUT the bytes to the storage URL Clio gave us (no Clio token). */
  async putFile(url: string, headers: Record<string, string>, body: string) {
    if (!/^https:\/\//.test(url) && !url.startsWith(this.cfg.host)) throw new SyncHttpError("Clio gave an upload address that isn't https", 502);
    const res = await this.fetch(url, { method: "PUT", headers, body });
    if (res.status < 200 || res.status >= 300) throw new SyncHttpError(`The file upload to Clio's storage failed (HTTP ${res.status})`, 502);
  }
}

export { ClioApiError };
