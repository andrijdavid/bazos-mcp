import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BazosClient } from '../src/bazos-client.js';
import { HarRecorder } from '../src/har.js';
import { SessionStore } from '../src/session.js';
import type { NewAd } from '../src/types.js';

const AD: NewAd = {
  section: 'EL',
  category: '390',
  title: 'Chladnička',
  description: 'Funkčná',
  price: '50',
  price_type: 'EXACT',
  zip_code: '811 01',
  latitude: '48.145542',
  longitude: '17.108657',
  name: 'Jano',
  phone: '+421905123456',
  email: 'jano@example.com',
  password: 'heslo',
};

type RequestInit = NonNullable<Parameters<typeof fetch>[1]>;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe('BazosClient write operations', () => {
  let dir: string;
  let session: SessionStore;
  let client: BazosClient;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bazos-client-'));
    session = new SessionStore(join(dir, 'session.json'));
    client = new BazosClient(session);
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 1000 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it('requests an SMS code with the persisted device id', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(jsonResponse({ ok: true }));

    await client.requestPhoneVerification('sk', '+421905123456');

    const [url, init] = fetchSpy.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe('https://www.bazos.sk/api/v1/confirm-phone-post.php?platform=android');
    expect(init.method).toBe('POST');
    expect(JSON.parse(new TextDecoder().decode(init.body as Uint8Array))).toEqual({
      phone_number: '+421905123456',
    });
    expect((init.headers as Record<string, string>)['x-deviceid']).toBe(session.identity.deviceId);
  });

  it('stores the token returned by verification and hides it from the result', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(jsonResponse({ token: 'abc123', message: 'OK' }));

    const result = await client.verifyPhone('sk', '+421905123456', '1234');

    expect(session.getToken('sk')).toBe('abc123');
    expect(client.isVerified('sk')).toBe(true);
    expect(JSON.stringify(result)).not.toContain('abc123');
  });

  it('fails verification when no token comes back', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(jsonResponse({ message: 'Zlý kód' }));
    await expect(client.verifyPhone('sk', '+421905123456', '0000')).rejects.toThrow('did not return a token');
  });

  it('refuses to create an ad without verification', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch');
    await expect(client.createAd('sk', AD)).rejects.toThrow('request_phone_verification');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('posts the ad as multipart with token and images', async () => {
    session.setToken('sk', 'tok');
    const image = join(dir, 'photo.jpg');
    writeFileSync(image, Buffer.from([0xff, 0xd8, 0xff]));
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(jsonResponse({ ad_id: '99' }));

    const result = await client.createAd('sk', AD, [image]);

    expect(result).toEqual({ ad_id: '99' });
    const [url, init] = fetchSpy.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).toBe('https://www.bazos.sk/api/v1/ad-insert.php');
    expect((init.headers as Record<string, string>).token).toBe('tok');
    const headers = init.headers as Record<string, string>;
    expect(headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    const form = await new Response(init.body as Uint8Array, { headers }).formData();
    expect(form.get('title')).toBe('Chladnička');
    expect(form.get('price_type')).toBe('EXACT');
    const file = form.get('image_1') as File;
    expect(file.type).toBe('image/jpeg');
    expect(file.size).toBe(3);
  });

  it('records requests and responses to a HAR file', async () => {
    const harPath = join(dir, 'out.har');
    const recorded = new BazosClient(session, new HarRecorder(harPath));
    session.setToken('sk', 'tok');
    const image = join(dir, 'photo.jpg');
    writeFileSync(image, Buffer.from([0xff, 0xd8, 0xff]));
    vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ ok: 1 }))
      .mockResolvedValueOnce(jsonResponse({ ad_id: '99' }, 201));

    await recorded.requestPhoneVerification('sk', '+421905123456');
    await recorded.createAd('sk', AD, [image]);

    const har = JSON.parse(readFileSync(harPath, 'utf8'));
    expect(har.log.version).toBe('1.2');
    const [sms, insert] = har.log.entries;
    expect(sms.request.postData.text).toBe('{"phone_number":"+421905123456"}');
    expect(sms.response.content.text).toBe('{"ok":1}');
    expect(insert.response.status).toBe(201);
    expect(insert.request.postData.params).toContainEqual({ name: 'title', value: 'Chladnička' });
    expect(insert.request.postData.params).toContainEqual(
      expect.objectContaining({ name: 'image_1', fileName: 'photo.jpg', contentType: 'image/jpeg' })
    );
    expect(statSync(harPath).mode & 0o777).toBe(0o600);
  });

  it('rejects unsupported image types before sending', async () => {
    session.setToken('sk', 'tok');
    const fetchSpy = vi.spyOn(global, 'fetch');
    await expect(client.createAd('sk', AD, ['/tmp/doc.pdf'])).rejects.toThrow('Unsupported image type');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('surfaces the Bazos error message on 403', async () => {
    session.setToken('sk', 'stale');
    vi.spyOn(global, 'fetch').mockResolvedValue(
      jsonResponse({ error_code: '1', message: 'Neoverené číslo' }, 403)
    );
    await expect(client.deleteAd('sk', '1')).rejects.toThrow(/Neoverené číslo.*request_phone_verification/);
  });
});
