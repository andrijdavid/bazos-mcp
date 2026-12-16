// SPDX-License-Identifier: AGPL-3.0-only

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Domain } from './config.js';
import { generateUserAgent } from './user-agent.js';

// Bazos binds a phone verification token to the X-DeviceId it was issued for,
// so authenticated calls must keep the same device identity across restarts.
export interface SessionData {
  deviceId: string;
  userAgent: string;
  tokens: Partial<Record<Domain, string>>;
}

export function defaultSessionPath(): string {
  const dir = process.env.BAZOS_MCP_CONFIG_DIR ?? join(homedir(), '.config', 'bazos-mcp');
  return join(dir, 'session.json');
}

export class SessionStore {
  private data: SessionData | undefined;
  private readonly path: string;

  constructor(path: string = defaultSessionPath()) {
    this.path = path;
  }

  get identity(): { deviceId: string; userAgent: string } {
    const { deviceId, userAgent } = this.load();
    return { deviceId, userAgent };
  }

  getToken(domain: Domain): string | undefined {
    return this.load().tokens[domain];
  }

  setToken(domain: Domain, token: string): void {
    const data = this.load();
    data.tokens[domain] = token;
    this.save(data);
  }

  private load(): SessionData {
    if (this.data) return this.data;

    if (existsSync(this.path)) {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<SessionData>;
      if (parsed.deviceId && parsed.userAgent) {
        this.data = { deviceId: parsed.deviceId, userAgent: parsed.userAgent, tokens: parsed.tokens ?? {} };
        return this.data;
      }
    }

    const { deviceId, userAgent } = generateUserAgent();
    this.data = { deviceId, userAgent, tokens: {} };
    this.save(this.data);
    return this.data;
  }

  private save(data: SessionData): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    writeFileSync(this.path, JSON.stringify(data, null, 2), { mode: 0o600 });
    chmodSync(this.path, 0o600);
  }
}
