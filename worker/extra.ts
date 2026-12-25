/** The store operations that live outside worker/index.ts, by name: DemoStore.extra runs them inside the Durable Object. */
import { demoHolds, demoNow, demoPublish, demoRecord, type DemoHost } from './demo';
import { saveFrame } from './saves';
import { plantsDelete, plantsFile, plantsList, plantsPut, plantsSetList, plantsStored } from './plants';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Op = (storage: DurableObjectStorage, ...args: any[]) => unknown;
const PLANTS: Record<string, Op> = { plantsDelete, plantsFile, plantsList, plantsPut, plantsSetList, plantsStored };
const DEMO: Record<string, (host: DemoHost, storage: DurableObjectStorage, ...args: any[]) => unknown> = { demoHolds, demoNow, demoPublish, demoRecord, saveFrame };

export const runExtra = (host: DemoHost, storage: DurableObjectStorage, op: string, args: unknown[]): unknown => {
  if (Object.hasOwn(PLANTS, op)) return PLANTS[op](storage, ...args);
  if (Object.hasOwn(DEMO, op)) return DEMO[op](host, storage, ...args);
  throw new Error(`no store operation ${op}`);
};
