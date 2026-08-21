import { randomBytes, scryptSync } from "node:crypto";

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
const password = Array.from(randomBytes(20), (byte) => alphabet[byte % alphabet.length]).join("");
const salt = randomBytes(16).toString("hex");
const hash = scryptSync(password, salt, 64).toString("hex");

console.log("\nProofIT AI deployment secrets\n");
console.log(`WORKSPACE_PASSWORD=${password}`);
console.log(`APP_PASSWORD_HASH=scrypt$${salt}$${hash}`);
console.log(`SESSION_SECRET=${randomBytes(48).toString("base64url")}`);
console.log("\nSave the workspace password in your password manager. Add only APP_PASSWORD_HASH and SESSION_SECRET to Vercel.\n");
