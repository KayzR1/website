// Makes the key pair that signs Cortex's notifications. Run it on your own computer:  node scripts/make-push-keys.mjs
// Put the PUBLIC one in Vercel (Production) as PUSH_PUBLIC_KEY, and both in the drafts repo's secrets as PUSH_PUBLIC_KEY and PUSH_PRIVATE_KEY.
// Never commit the private one or paste it anywhere else.
import { createRequire } from 'node:module';
const { makeKeys } = createRequire(import.meta.url)('../api/_lib/webpush.js');
const k = makeKeys();
console.log(`PUSH_PUBLIC_KEY=${k.publicKey}\nPUSH_PRIVATE_KEY=${k.privateKey}`);
