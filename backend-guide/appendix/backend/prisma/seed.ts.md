# backend/prisma/seed.ts

Copy this file to `project/backend/prisma/seed.ts`. 44 lines. Generated from the real code: do not edit here.

```ts
import { PrismaClient } from '@prisma/client';
import argon2 from 'argon2';
import { authenticator } from 'otplib';
import { config } from '../src/config';
import { encrypt } from '../src/lib/crypto';
import { FLAG_DEFS } from '../src/lib/flags';

const db = new PrismaClient();

// Every switch the code reads (lib/flags.ts), created with its default. Staff change them in the console.
const FLAGS = Object.entries(FLAG_DEFS).map(([key, d]) => ({ key, enabled: d.fallback, description: d.description }));

async function main() {
  for (const f of FLAGS) {
    await db.featureFlag.upsert({ where: { key: f.key }, create: f, update: { description: f.description } });
  }
  console.log(`Feature flags ready (${FLAGS.length})`);

  const email = config.SEED_ADMIN_EMAIL.toLowerCase();
  const password = config.SEED_ADMIN_PASSWORD;
  if (!email || password.length < 12) {
    console.log('Skipping admin: set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (12+ chars) in .env');
    return;
  }
  if (await db.adminUser.findUnique({ where: { email } })) {
    console.log(`Admin ${email} already exists. Nothing to do.`);
    return;
  }
  const secret = authenticator.generateSecret();
  await db.adminUser.create({
    data: { email, name: 'Super Admin', role: 'SUPER_ADMIN', passwordHash: await argon2.hash(password), totpSecretEnc: encrypt(secret) },
  });
  console.log(`\nSuper admin created: ${email}`);
  console.log(authenticator.keyuri(email, 'PennyVault Admin', secret));
  console.log(`Secret: ${secret}\n`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
```
