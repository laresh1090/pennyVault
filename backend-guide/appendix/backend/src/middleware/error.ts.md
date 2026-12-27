# backend/src/middleware/error.ts

Copy this file to `project/backend/src/middleware/error.ts`. 35 lines. Generated from the real code: do not edit here.

```ts
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../lib/errors';
import { logger } from '../logger';
import { reportError } from '../lib/monitoring';

export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({ error: { code: 'not_found', message: 'This endpoint does not exist.' } });
};

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: { code: 'invalid_input', message: 'Some fields are missing or invalid.', details: err.flatten().fieldErrors },
    });
    return;
  }
  if (err instanceof AppError) {
    if (err.status >= 500) {
      logger.error({ err, path: req.path }, err.message);
      reportError(err, { path: req.path });
    }
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  // Body that isn't valid JSON
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'invalid_json', message: 'The request body is not valid JSON.' } });
    return;
  }
  logger.error({ err, path: req.path }, 'Unhandled error');
  reportError(err, { path: req.path });
  res.status(500).json({ error: { code: 'server_error', message: 'Something went wrong on our side. Please try again.' } });
};
```
