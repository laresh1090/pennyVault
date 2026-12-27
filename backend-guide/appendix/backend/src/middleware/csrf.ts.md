# backend/src/middleware/csrf.ts

Copy this file to `project/backend/src/middleware/csrf.ts`. 17 lines. Generated from the real code: do not edit here.

```ts
import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors';

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * For cookie-based routes: writes must be JSON. Together with SameSite=Lax cookies and a
 * strict CORS origin, this stops other websites from making a signed-in browser call us
 * (a plain HTML form on another site can't send JSON).
 */
export const requireJson: RequestHandler = (req, _res, next) => {
  if (WRITE_METHODS.has(req.method) && !req.is('application/json')) {
    throw new AppError(415, 'json_required', 'Send requests with Content-Type: application/json.');
  }
  next();
};
```
