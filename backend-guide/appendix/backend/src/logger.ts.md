# backend/src/logger.ts

Copy this file to `project/backend/src/logger.ts`. 20 lines. Generated from the real code: do not edit here.

```ts
import pino from 'pino';
import { config } from './config';

export const logger = pino({
  level: config.NODE_ENV === 'test' ? 'silent' : 'info',
  // Never write secrets into logs
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      '*.password',
      '*.code',
      '*.secretKey',
    ],
    censor: '[hidden]',
  },
  transport: config.NODE_ENV === 'development' ? { target: 'pino-pretty', options: { colorize: true } } : undefined,
});
```
