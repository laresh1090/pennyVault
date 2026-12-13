// Builds pv.js. Development: frontend/public/v1/pv.js (served at http://localhost:3000/v1/pv.js).
// Production (--prod): dist/v1/pv.js for the CDN. Never make breaking changes to /v1/: add /v2/ instead.
import * as esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const prod = process.argv.includes('--prod');
const watch = process.argv.includes('--watch');

const options = {
  entryPoints: [path.join(here, 'src/index.ts')],
  bundle: true,
  minify: prod,
  sourcemap: prod ? false : 'linked',
  format: 'iife',
  target: ['es2018', 'chrome70', 'safari12', 'firefox68'],
  outfile: prod ? path.join(here, 'dist/v1/pv.js') : path.join(here, '../frontend/public/v1/pv.js'),
  define: {
    __PV_API__: JSON.stringify(process.env.PV_API || (prod ? 'https://api.pennyvault.com' : 'http://localhost:4000')),
    __PV_VERSION__: JSON.stringify(process.env.npm_package_version || '1.0.0'),
  },
  legalComments: 'none',
  logLevel: 'info',
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log('watching widget/src ...');
} else {
  await esbuild.build(options);
}
