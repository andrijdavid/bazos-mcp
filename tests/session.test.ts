import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../src/session.js';

describe('SessionStore', () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bazos-session-'));
    path = join(dir, 'nested', 'session.json');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the same device identity across instances', () => {
    const first = new SessionStore(path).identity;
    const second = new SessionStore(path).identity;
    expect(first.deviceId).toMatch(/^\d{8}$/);
    expect(second).toEqual(first);
  });

  it('stores tokens per domain', () => {
    new SessionStore(path).setToken('sk', 'tok-sk');
    const store = new SessionStore(path);
    expect(store.getToken('sk')).toBe('tok-sk');
    expect(store.getToken('cz')).toBeUndefined();
  });

  it('writes the file readable only by the owner', () => {
    new SessionStore(path).setToken('cz', 'secret');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, 'utf8')).tokens.cz).toBe('secret');
  });
});
