# backend/test/unit/rng.ts

Copy this file to `project/backend/test/unit/rng.ts`. 12 lines. Generated from the real code: do not edit here.

```ts
/** Small seeded random number generator, so "random" tests give the same cases every run. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
```
