# backend/src/lib/audit.ts

Copy this file to `project/backend/src/lib/audit.ts`. 37 lines. Generated from the real code: do not edit here.

```ts
import type { ActorType } from '@prisma/client';
import { db, toJson } from '../db';
import { logger } from '../logger';

export interface AuditEntry {
  actorType: ActorType;
  actorId?: string | null;
  merchantId?: string | null;
  action: string; // e.g. "plan.cancel", "merchant.approve"
  targetType?: string;
  targetId?: string;
  before?: unknown;
  after?: unknown;
  ip?: string;
}

/** Record an important action. Never throws: a failed audit write must not break the action. */
export async function audit(entry: AuditEntry): Promise<void> {
  try {
    await db.auditLog.create({
      data: {
        actorType: entry.actorType,
        actorId: entry.actorId ?? null,
        merchantId: entry.merchantId ?? null,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        before: entry.before === undefined ? undefined : toJson(entry.before),
        after: entry.after === undefined ? undefined : toJson(entry.after),
        ip: entry.ip,
      },
    });
  } catch (err) {
    logger.error({ err, action: entry.action }, 'Audit log write failed');
  }
}
```
