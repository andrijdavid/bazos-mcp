// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2024 Andrij David <andrijdavid@gmail.com>

import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { DOMAINS, API_PATHS, DEFAULTS } from './config.js';
import type { Domain } from './config.js';
import { HarRecorder } from './har.js';
import type { PreparedRequest } from './har.js';
import { RateLimiter } from './rate-limiter.js';
import { SessionStore } from './session.js';
import { generateUserAgent } from './user-agent.js';
import { buildSearchUrl, buildAdDetailUrl } from './utils.js';
import type {
  Ad,
  AdChanges,
  AdDetail,
  Category,
  NewAd,
  SearchParams,
  UserRating,
  ZipCode,
} from './types.js';

const IMAGE_MIME_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

export const MAX_IMAGES = 20;

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  query?: Record<string, string | number | undefined>;
  json?: unknown;
  form?: FormData;
  auth?: boolean;
}

interface ImageFile {
  bytes: Uint8Array;
  mime: string;
  name: string;
}

interface SentResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Headers;
  text: string;
}

export class BazosApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = 'BazosApiError';
    this.status = status;
    this.body = body;
  }
}

export class BazosClient {
  private readonly rateLimiter: RateLimiter;
  private readonly session: SessionStore;
  private readonly har: HarRecorder | undefined;

  constructor(session: SessionStore = new SessionStore(), har: HarRecorder | undefined = HarRecorder.fromEnv()) {
    this.session = session;
    this.har = har;
    this.rateLimiter = new RateLimiter({
      minDelayMs: DEFAULTS.minDelayMs,
      maxJitterMs: DEFAULTS.maxJitterMs,
    });
  }

  // Single exit point for HTTP, so every call can be recorded to the HAR file.
  private async send(prepared: PreparedRequest): Promise<SentResponse> {
    const started = new Date();
    try {
      const response = await fetch(prepared.url, {
        method: prepared.method,
        headers: prepared.headers,
        body: prepared.body,
      });
      const sent = {
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        text: await response.text(),
      };
      this.har?.record(prepared, started, sent);
      return sent;
    } catch (error) {
      this.har?.record(prepared, started, undefined, error);
      throw error;
    }
  }

  private async fetchJson<T>(url: string): Promise<T> {
    await this.rateLimiter.throttle();

    const { userAgent, deviceId } = generateUserAgent();

    const response = await this.send({
      url: new URL(url),
      method: 'GET',
      headers: {
        'user-agent': userAgent,
        'x-deviceid': deviceId,
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText} for ${url}`);
    }

    return JSON.parse(response.text) as T;
  }

  // Requests that touch the user's account use the persisted device identity,
  // because the verification token only works with the device ID it was issued for.
  private async request<T>(domain: Domain, path: string, options: RequestOptions = {}): Promise<T> {
    await this.rateLimiter.throttle();

    const url = new URL(`/api/v1/${path}`, this.getBaseUrl(domain));
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const { userAgent, deviceId } = this.session.identity;
    const headers: Record<string, string> = {
      'user-agent': userAgent,
      'x-deviceid': deviceId,
    };

    if (options.auth) {
      const token = this.session.getToken(domain);
      if (!token) {
        throw new BazosApiError(
          `Not verified on bazos.${domain}. Call request_phone_verification first.`,
          403,
          null
        );
      }
      headers.token = token;
    }

    const prepared: PreparedRequest = { url, method: options.method ?? 'GET', headers };
    if (options.json !== undefined) {
      headers['content-type'] = 'application/json; charset=utf-8';
      prepared.body = new TextEncoder().encode(JSON.stringify(options.json));
    } else if (options.form) {
      // Encode the multipart body up front so the exact bytes and boundary are known.
      const encoded = new Request(url, { method: 'POST', body: options.form });
      headers['content-type'] = encoded.headers.get('content-type') ?? 'multipart/form-data';
      prepared.body = new Uint8Array(await encoded.arrayBuffer());
      prepared.formParams = [...options.form.entries()].map(([name, value]) =>
        typeof value === 'string'
          ? { name, value }
          : { name, fileName: value.name, contentType: value.type, value: `<${value.size} bytes>` }
      );
    }

    const response = await this.send(prepared);
    const text = response.text;
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch {
      // keep raw text, Bazos sometimes answers with an empty or HTML body
    }

    if (!response.ok) {
      const apiMessage =
        data && typeof data === 'object' && 'message' in data ? String(data.message) : text;
      const hint =
        response.status === 403
          ? ' The phone verification is missing or expired, call request_phone_verification again.'
          : '';
      throw new BazosApiError(
        `HTTP ${response.status} from bazos.${domain} ${path}: ${apiMessage}${hint}`,
        response.status,
        data
      );
    }

    return data as T;
  }

  getBaseUrl(domain: Domain): string {
    return DOMAINS[domain];
  }

  isVerified(domain: Domain): boolean {
    return Boolean(this.session.getToken(domain));
  }

  async searchAds(domain: Domain, params: SearchParams): Promise<Ad[]> {
    const baseUrl = this.getBaseUrl(domain);
    const url = buildSearchUrl(baseUrl, API_PATHS.ads, params);
    return this.fetchJson<Ad[]>(url);
  }

  async getAdDetail(domain: Domain, adId: string): Promise<AdDetail> {
    const baseUrl = this.getBaseUrl(domain);
    const url = buildAdDetailUrl(baseUrl, adId);
    return this.fetchJson<AdDetail>(url);
  }

  async getUserRatings(domain: Domain, params: SearchParams): Promise<UserRating[]> {
    const baseUrl = this.getBaseUrl(domain);
    const url = buildSearchUrl(baseUrl, API_PATHS.ratings, {
      offset: params.offset,
      limit: params.limit,
      phone: params.phone,
      email: params.email,
    });
    return this.fetchJson<UserRating[]>(url);
  }

  async getCategories(domain: Domain, section: string): Promise<Category[]> {
    return this.request<Category[]>(domain, 'categories.php', { query: { section } });
  }

  async getZipCodes(domain: Domain, latitude: number, longitude: number): Promise<ZipCode[]> {
    return this.request<ZipCode[]>(domain, 'zip.php', { query: { latitude, longitude } });
  }

  async requestPhoneVerification(domain: Domain, phoneNumber: string): Promise<unknown> {
    return this.request(domain, 'confirm-phone-post.php', {
      method: 'POST',
      query: { platform: 'android' },
      json: { phone_number: phoneNumber },
    });
  }

  async verifyPhone(domain: Domain, phoneNumber: string, code: string): Promise<unknown> {
    const data = await this.request<Record<string, unknown>>(domain, 'confirm-phone-put.php', {
      method: 'PUT',
      json: { code: Number(code), phone_number: phoneNumber },
    });

    const token = data && typeof data === 'object' ? data.token : undefined;
    if (typeof token !== 'string' || token === '') {
      throw new BazosApiError(
        `Verification did not return a token: ${JSON.stringify(data)}`,
        200,
        data
      );
    }
    this.session.setToken(domain, token);
    return { verified: true, ...data, token: undefined };
  }

  private async readLocalImages(imagePaths: string[]): Promise<ImageFile[]> {
    if (imagePaths.length > MAX_IMAGES) {
      throw new Error(`Too many images: ${imagePaths.length}, Bazos allows at most ${MAX_IMAGES}.`);
    }
    // Validate every path before reading any, so a bad one fails before anything is sent.
    const typed = imagePaths.map((path) => {
      const mime = IMAGE_MIME_TYPES[extname(path).toLowerCase()];
      if (!mime) {
        throw new Error(`Unsupported image type: ${basename(path)}. Use JPG, PNG or WebP.`);
      }
      return { path, mime };
    });
    return Promise.all(
      typed.map(async ({ path, mime }) => ({ bytes: await readFile(path), mime, name: basename(path) }))
    );
  }

  private async downloadImages(urls: string[]): Promise<ImageFile[]> {
    const images: ImageFile[] = [];
    for (const [index, url] of urls.entries()) {
      const response = await fetch(url, { headers: { 'user-agent': this.session.identity.userAgent } });
      if (!response.ok) {
        throw new Error(`Could not download existing photo ${url}: HTTP ${response.status}`);
      }
      const mime = response.headers.get('content-type')?.split(';')[0] ?? 'image/jpeg';
      images.push({ bytes: new Uint8Array(await response.arrayBuffer()), mime, name: `image_${index + 1}.jpg` });
    }
    return images;
  }

  private buildAdForm(fields: Record<string, string>, images: ImageFile[]): FormData {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) {
      form.append(key, value);
    }
    for (const [index, image] of images.entries()) {
      form.append(`image_${index + 1}`, new Blob([image.bytes], { type: image.mime }), image.name);
    }
    return form;
  }

  // On success Bazos answers with the full detail of the new ad (same shape as ad-detail-2.php).
  async createAd(domain: Domain, ad: NewAd, imagePaths: string[] = []): Promise<AdDetail> {
    const images = await this.readLocalImages(imagePaths);
    const form = this.buildAdForm({ ...ad }, images);
    return this.request<AdDetail>(domain, 'ad-insert.php', { method: 'POST', form, auth: true });
  }

  // The owner's view of an ad: includes email and the ad password, needs the token.
  async getOwnAdDetail(domain: Domain, adId: string): Promise<AdDetail> {
    return this.request<AdDetail>(domain, 'ad-detail-2.php', {
      query: { ad_id: adId, edit: 'true' },
      auth: true,
    });
  }

  // ad-edit.php replaces the whole ad, photos included: photos not sent are removed.
  // So unchanged fields come from the current ad, and without imagePaths the current
  // photos are downloaded and sent back.
  async updateAd(
    domain: Domain,
    adId: string,
    changes: AdChanges,
    imagePaths?: string[]
  ): Promise<AdDetail> {
    const newImages = imagePaths ? await this.readLocalImages(imagePaths) : undefined;
    const current = await this.getOwnAdDetail(domain, adId);

    const fields: Record<string, string> = {
      ad_id: current.id,
      section: current.section.id,
      category: current.category.id,
      title: current.title,
      description: current.description,
      price: current.price,
      price_type: current.price_type,
      zip_code: current.zip_code,
      latitude: current.latitude,
      longitude: current.longitude,
      name: current.name,
      phone: current.phone,
      email: current.email ?? '',
      password: current.password ?? '',
    };
    for (const [key, value] of Object.entries(changes)) {
      if (value !== undefined) fields[key] = String(value);
    }

    const images = newImages ?? (await this.downloadImages(current.images ?? []));
    const form = this.buildAdForm(fields, images);
    return this.request<AdDetail>(domain, 'ad-edit.php', {
      method: 'POST',
      query: { ad_id: adId },
      form,
      auth: true,
    });
  }

  async deleteAd(domain: Domain, adId: string): Promise<unknown> {
    return this.request(domain, 'ad-remove.php', {
      method: 'DELETE',
      query: { ad_id: adId },
      auth: true,
    });
  }
}
