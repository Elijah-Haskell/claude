// Field-level encryption for the most sensitive estate data (SSNs, account numbers, stored
// passwords and recovery phrases). AES-256-GCM with a key from ESTATE_DATA_KEY.
//
// Without ESTATE_DATA_KEY the app refuses to store those secrets at all (it keeps only the
// last four characters), rather than storing them in plain text.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { EngineError } from "../engine.ts";

let overrideKey: string | null | undefined;
/** Tests set a key here instead of the environment. */
export function setDataKey(k: string | null | undefined) {
  overrideKey = k;
}
export function dataKey(): string | null {
  if (overrideKey !== undefined) return overrideKey;
  return process.env.ESTATE_DATA_KEY || null;
}
export const canStoreSecrets = () => !!dataKey();

const keyBytes = (secret: string) => createHash("sha256").update("estate:" + secret).digest();

export function seal(plain: string): string {
  const k = dataKey();
  if (!k) throw new EngineError("Secrets can't be stored until ESTATE_DATA_KEY is set on the server", 400);
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyBytes(k), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["e1", iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")].join(":");
}

export function open(stored: string): string {
  const k = dataKey();
  if (!k) throw new EngineError("ESTATE_DATA_KEY is not set, so stored secrets can't be read", 500);
  const [v, iv, tag, body] = stored.split(":");
  if (v !== "e1" || !iv || !tag || body == null) throw new EngineError("Stored secret is not in the expected format", 500);
  const d = createDecipheriv("aes-256-gcm", keyBytes(k), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8");
}

/** Digits only, last four. */
export const last4 = (s: string) => s.replace(/\D/g, "").slice(-4) || s.slice(-4);
