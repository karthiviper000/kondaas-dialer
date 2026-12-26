/**
 * Staff members' own mobile numbers are stored encrypted (AES-256-GCM). The key is a separate file next to
 * .env, not in the data folder, so a copy of the database alone does not reveal the numbers.
 * The same number always gives the same text, so the database can still refuse duplicates.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { config } from "./config";

const PREFIX = "enc1:";
export const keyFile = process.env.NUMBER_KEY_FILE || path.join(path.dirname(path.resolve(config.dataDir)), "number-key.txt");
export let keyIsNew = false;

function loadKey(): Buffer {
  if (existsSync(keyFile)) {
    const line = readFileSync(keyFile, "utf8").split(/\r?\n/).map((x) => x.trim()).find((x) => /^[A-Za-z0-9+/]{43}=$/.test(x));
    // Never replace a file that is there but unreadable: it may be the only copy.
    if (!line) throw new Error(`${keyFile} is damaged. Put your saved copy back, then start again.`);
    return Buffer.from(line, "base64");
  }
  const key = randomBytes(32);
  writeFileSync(keyFile, `Key for the staff mobile numbers in the call switch database.\r\nKeep a copy somewhere safe, and not together with the database.\r\n${key.toString("base64")}\r\n`, { mode: 0o600, flag: "wx" });
  keyIsNew = true;
  return key;
}
const key = loadKey();
const sub = (label: string) => createHmac("sha256", key).update(label).digest();
const encKey = sub("encrypt"), ivKey = sub("iv");

export const isSealed = (v: unknown): v is string => typeof v === "string" && v.startsWith(PREFIX);

export function seal<T extends string | null | undefined>(v: T): T {
  if (!v || isSealed(v)) return v;
  const iv = createHmac("sha256", ivKey).update(v).digest().subarray(0, 12);
  const c = createCipheriv("aes-256-gcm", encKey, iv);
  const body = Buffer.concat([c.update(v, "utf8"), c.final()]);
  return (PREFIX + Buffer.concat([iv, body, c.getAuthTag()]).toString("base64")) as T;
}

/** Back to plain text; null if it was made with another key. */
export function open(v: string): string | null {
  if (!isSealed(v)) return v;
  try {
    const b = Buffer.from(v.slice(PREFIX.length), "base64");
    const d = createDecipheriv("aes-256-gcm", encKey, b.subarray(0, 12));
    d.setAuthTag(b.subarray(-16));
    return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}
