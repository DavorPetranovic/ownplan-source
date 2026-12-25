/**
 * P1 worker plumbing (pure parts): per-project Durable Object naming from the
 * X-Project-Id header, the shared JSON-array batch validator behind the
 * notes/perf/events/corrections endpoints, and the agent bearer-token check
 * that (together with the owner session) gates headless writes once
 * AGENT_TOKEN is provisioned. Runtime glue lives in worker/index.ts and is
 * exercised there; everything here is plain functions over plain values.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROJECT_DO_NAME,
  MAX_EVENTS_BYTES,
  parseJsonArrayPayload,
  projectDoName,
} from '../worker/logic';
import { agentTokenValid, bearerToken } from '../worker/authLogic';

describe('projectDoName', () => {
  it('absent/blank header keeps the legacy shared DO', () => {
    expect(projectDoName(null)).toEqual({ ok: true, name: DEFAULT_PROJECT_DO_NAME });
    expect(projectDoName(undefined)).toEqual({ ok: true, name: DEFAULT_PROJECT_DO_NAME });
    expect(projectDoName('')).toEqual({ ok: true, name: DEFAULT_PROJECT_DO_NAME });
    expect(projectDoName('   ')).toEqual({ ok: true, name: DEFAULT_PROJECT_DO_NAME });
  });

  it('valid slugs map to a prefixed DO name', () => {
    expect(projectDoName('repro-001')).toEqual({ ok: true, name: 'project:repro-001' });
    expect(projectDoName('  repro-001  ')).toEqual({ ok: true, name: 'project:repro-001' });
    expect(projectDoName('a2c')).toEqual({ ok: true, name: 'project:a2c' });
  });

  it('the prefix keeps even a project literally named "demo" off the legacy DO', () => {
    expect(projectDoName('demo')).toEqual({ ok: true, name: 'project:demo' });
  });

  it('rejects malformed ids', () => {
    for (const bad of ['ab', 'ABC', 'has space', '-lead', 'a'.repeat(65), 'ünïcode', 'a/b']) {
      expect(projectDoName(bad).ok, bad).toBe(false);
    }
  });
});

describe('parseJsonArrayPayload', () => {
  it('accepts a JSON array and returns its items', () => {
    const r = parseJsonArrayPayload('[1, {"a": 2}]', MAX_EVENTS_BYTES, 'events');
    expect(r).toEqual({ ok: true, items: [1, { a: 2 }] });
  });

  it('rejects non-arrays, bad JSON, and oversize bodies (label in the message)', () => {
    expect(parseJsonArrayPayload('{"a":1}', 1000, 'events')).toMatchObject({ ok: false });
    expect(parseJsonArrayPayload('nope', 1000, 'events')).toMatchObject({ ok: false });
    const big = parseJsonArrayPayload('[1]', 1, 'corrections');
    expect(big.ok).toBe(false);
    if (!big.ok) expect(big.error).toContain('corrections');
  });
});

describe('agent bearer token', () => {
  it('parses the Authorization header case-insensitively', () => {
    expect(bearerToken('Bearer abc')).toBe('abc');
    expect(bearerToken('bearer abc')).toBe('abc');
    expect(bearerToken('Token abc')).toBeNull();
    expect(bearerToken(null)).toBeNull();
  });

  it('valid only when a token is present AND matches a configured secret', () => {
    expect(agentTokenValid('Bearer abc', 'abc')).toBe(true);
    expect(agentTokenValid('Bearer abc', 'xyz')).toBe(false);
    expect(agentTokenValid(null, 'abc')).toBe(false);
    // An unprovisioned secret disables bearer access.
    expect(agentTokenValid('Bearer abc', undefined)).toBe(false);
    expect(agentTokenValid('Bearer abc', '')).toBe(false);
  });
});
