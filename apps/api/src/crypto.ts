import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Clé de chiffrement des secrets stockés. En production elle doit venir de l'environnement
// (jamais du disque de données, sinon la base et sa clé se retrouvent ensemble).
export function loadSecretKey(opts: { env?: string; dataDir: string; production: boolean }): Buffer {
  if (opts.env) {
    const key = Buffer.from(opts.env, "base64");
    if (key.length !== 32) throw new Error("APP_SECRET_KEY doit faire 32 octets en base64 (openssl rand -base64 32)");
    return key;
  }
  if (opts.production) throw new Error("APP_SECRET_KEY est requis en production");

  // Dev uniquement: clé générée une fois et gardée dans le dossier de données (ignoré par git).
  mkdirSync(opts.dataDir, { recursive: true });
  const file = join(opts.dataDir, "secret.key");
  if (existsSync(file)) return Buffer.from(readFileSync(file, "utf8").trim(), "base64");
  const key = randomBytes(32);
  writeFileSync(file, key.toString("base64"), { mode: 0o600 });
  return key;
}

// Format: "v1:" + base64(iv[12] | tag[16] | ciphertext). AES-256-GCM authentifie le contenu.
export function encrypt(key: Buffer, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return "v1:" + Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

export function decrypt(key: Buffer, encrypted: string): string {
  if (!encrypted.startsWith("v1:")) throw new Error("Format de secret inconnu");
  const buf = Buffer.from(encrypted.slice(3), "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8");
}
