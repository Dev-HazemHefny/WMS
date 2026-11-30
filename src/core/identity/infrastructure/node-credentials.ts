import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Credentials } from "../application/ports";

const derive = promisify(scrypt);
const saltBytes = 16;
const hashBytes = 64;
const digestPattern = /^s1:([0-9a-fA-F]{32}):([0-9a-fA-F]{128})$/;
const dummySalt = "00".repeat(saltBytes);

export const nodeCredentials: Credentials = {
  async hashPassword(password) {
    const salt = randomBytes(saltBytes).toString("hex");
    const hash = (await derive(password, salt, hashBytes)) as Buffer;
    return "s1:" + salt + ":" + hash.toString("hex");
  },
  async prepareVerification(password, digest) {
    const match = typeof digest === "string" && digest.length === 164 ? digestPattern.exec(digest) : null;
    const hash = (await derive(password, match?.[1] ?? dummySalt, hashBytes)) as Buffer;
    return () => match !== null && timingSafeEqual(hash, Buffer.from(match[2], "hex"));
  },
};
