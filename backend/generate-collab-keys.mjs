import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
if (!process.argv[2]) throw new Error('Supply a private key output directory outside the source repository.');
const directory=resolve(process.argv[2]);
mkdirSync(directory,{recursive:true,mode:0o700});
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const secret=join(directory,'collab-bob-private.pem'),pub=join(directory,'collab-bob-public.pem');
writeFileSync(secret,privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx',mode:0o600});
writeFileSync(pub,publicKey.export({type:'spki',format:'pem'}),{flag:'wx',mode:0o644});
console.log('Created keypair in the requested directory. Put private PEM only in Collab server secrets; put public PEM in Bob server secrets. Protect the directory using your operating system access controls.');

