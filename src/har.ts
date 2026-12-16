// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// Optional HTTP Archive (HAR 1.2) recording of every request the server sends,
// enabled with BAZOS_MCP_HAR=/path/to/file.har. Entries are appended across
// restarts. The file holds the verification token, so it is written with mode 600.

interface NameValue {
  name: string;
  value: string;
}

interface HarParam {
  name: string;
  value?: string;
  fileName?: string;
  contentType?: string;
}

interface HarEntry {
  startedDateTime: string;
  time: number;
  request: {
    method: string;
    url: string;
    httpVersion: string;
    cookies: [];
    headers: NameValue[];
    queryString: NameValue[];
    postData?: { mimeType: string; text?: string; params?: HarParam[] };
    headersSize: -1;
    bodySize: number;
  };
  response: {
    status: number;
    statusText: string;
    httpVersion: string;
    cookies: [];
    headers: NameValue[];
    content: { size: number; mimeType: string; text: string };
    redirectURL: string;
    headersSize: -1;
    bodySize: number;
  };
  cache: Record<string, never>;
  timings: { send: number; wait: number; receive: number };
  _error?: string;
}

export interface PreparedRequest {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body?: Uint8Array;
  // Describes multipart fields for the HAR, since raw image bytes do not belong in JSON text.
  formParams?: HarParam[];
}

function headerList(headers: Record<string, string> | Headers): NameValue[] {
  const entries = headers instanceof Headers ? [...headers.entries()] : Object.entries(headers);
  return entries.map(([name, value]) => ({ name, value }));
}

export class HarRecorder {
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  static fromEnv(): HarRecorder | undefined {
    const path = process.env.BAZOS_MCP_HAR;
    return path ? new HarRecorder(path) : undefined;
  }

  record(
    request: PreparedRequest,
    started: Date,
    response: { status: number; statusText: string; headers: Headers; text: string } | undefined,
    error?: unknown
  ): void {
    const elapsed = Date.now() - started.getTime();
    const contentType = request.headers['content-type'];

    const entry: HarEntry = {
      startedDateTime: started.toISOString(),
      time: elapsed,
      request: {
        method: request.method,
        url: request.url.toString(),
        httpVersion: 'HTTP/1.1',
        cookies: [],
        headers: headerList(request.headers),
        queryString: [...request.url.searchParams.entries()].map(([name, value]) => ({ name, value })),
        headersSize: -1,
        bodySize: request.body?.byteLength ?? 0,
      },
      response: {
        status: response?.status ?? 0,
        statusText: response?.statusText ?? '',
        httpVersion: 'HTTP/1.1',
        cookies: [],
        headers: response ? headerList(response.headers) : [],
        content: {
          size: response ? Buffer.byteLength(response.text) : 0,
          mimeType: response?.headers.get('content-type') ?? '',
          text: response?.text ?? '',
        },
        redirectURL: '',
        headersSize: -1,
        bodySize: response ? Buffer.byteLength(response.text) : 0,
      },
      cache: {},
      timings: { send: 0, wait: elapsed, receive: 0 },
    };

    if (request.body && contentType) {
      entry.request.postData = request.formParams
        ? { mimeType: contentType, params: request.formParams }
        : { mimeType: contentType, text: Buffer.from(request.body).toString('utf8') };
    }
    if (error) entry._error = error instanceof Error ? error.message : String(error);

    this.append(entry);
  }

  private append(entry: HarEntry): void {
    let har = { log: { version: '1.2', creator: { name: 'bazos-mcp', version: '0.1.4' }, entries: [] as HarEntry[] } };
    if (existsSync(this.path)) {
      try {
        har = JSON.parse(readFileSync(this.path, 'utf8'));
      } catch {
        // a broken file is replaced rather than blocking requests
      }
    }
    har.log.entries.push(entry);
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(har, null, 2), { mode: 0o600 });
  }
}
