/**
 * pnpm vapid-keys
 *
 * Prints a new VAPID key pair for web push (docs/operations.md, "Notifications"): a P-256 key, both halves
 * base64url, the same as `web-push generate-vapid-keys` gives. The private key is a secret; the public key goes to
 * every browser that turns notifications on. Changing the pair later means every browser has to turn them on again.
 */
import { createECDH } from "node:crypto";

const ecdh = createECDH("prime256v1");
ecdh.generateKeys();
// The private key can come back shorter when it starts with zero bytes; push libraries want all 32.
const privateKey = Buffer.concat([Buffer.alloc(32), ecdh.getPrivateKey()]).subarray(-32);
console.log(`VAPID_PUBLIC_KEY=${ecdh.getPublicKey().toString("base64url")}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey.toString("base64url")}`);
