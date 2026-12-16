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

  describe('updateAd', () => {
    const CURRENT = {
      id: '42',
      title: 'Starý nadpis',
      description: 'Starý text',
      price: '10',
      price_type: 'EXACT',
      name: 'Jano',
      phone: '+421905123456',
      email: 'jano@example.com',
      password: '',
      zip_code: '811 01',
      latitude: '48.1',
      longitude: '17.1',
      category: { id: '424', title: 'Príslušenstvo', url: 'prislusenstvo' },
      section: { id: 'AU', title: 'Auto', url: 'auto', image: '' },
      images: ['https://www.bazos.sk/img/1/42/42.jpg'],
    };

    function mockBazos(): ReturnType<typeof vi.spyOn> {
      return vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('ad-detail-2.php')) return jsonResponse(CURRENT);
        if (url.includes('/img/')) {
          return new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'content-type': 'image/jpeg' } });
        }
        if (url.includes('ad-edit.php')) return jsonResponse({ ...CURRENT, description: 'Nový text' });
        return new Response('unexpected', { status: 500 });
      });
    }

    async function editForm(fetchSpy: ReturnType<typeof vi.spyOn>): Promise<{ url: string; form: FormData }> {
      const call = fetchSpy.mock.calls.find(([input]) => String(input).includes('ad-edit.php'));
      const [url, init] = call as [URL, RequestInit];
      const headers = init.headers as Record<string, string>;
      const form = await new Response(init.body as Uint8Array, { headers }).formData();
      return { url: String(url), form };
    }

    beforeEach(() => session.setToken('sk', 'tok'));

    it('keeps unchanged fields and sends the current photos back', async () => {
      const fetchSpy = mockBazos();

      await client.updateAd('sk', '42', { description: 'Nový text' });

      const detailUrl = String(fetchSpy.mock.calls[0][0]);
      expect(detailUrl).toContain('ad_id=42');
      expect(detailUrl).toContain('edit=true');
      const { url, form } = await editForm(fetchSpy);
      expect(url).toBe('https://www.bazos.sk/api/v1/ad-edit.php?ad_id=42');
      expect(form.get('ad_id')).toBe('42');
      expect(form.get('description')).toBe('Nový text');
      expect(form.get('title')).toBe('Starý nadpis');
      expect(form.get('price')).toBe('10');
      expect(form.get('section')).toBe('AU');
      expect(form.get('category')).toBe('424');
      expect(form.get('password')).toBe('');
      const photo = form.get('image_1') as File;
      expect(photo.size).toBe(4);
      expect(form.get('image_2')).toBeNull();
    });

    it('replaces the photos with local files when image_paths are given', async () => {
      const image = join(dir, 'new.png');
      writeFileSync(image, Buffer.from([9, 9]));
      const fetchSpy = mockBazos();

      await client.updateAd('sk', '42', {}, [image]);

      expect(fetchSpy.mock.calls.some(([input]) => String(input).includes('/img/'))).toBe(false);
      const { form } = await editForm(fetchSpy);
      const photo = form.get('image_1') as File;
      expect(photo.type).toBe('image/png');
      expect(photo.size).toBe(2);
      expect(form.get('description')).toBe('Starý text');
    });

    it('does not touch the ad when a photo cannot be downloaded', async () => {
      const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('ad-detail-2.php')) return jsonResponse(CURRENT);
        return new Response('gone', { status: 404 });
      });

      await expect(client.updateAd('sk', '42', { title: 'X' })).rejects.toThrow('Could not download existing photo');
      expect(fetchSpy.mock.calls.some(([input]) => String(input).includes('ad-edit.php'))).toBe(false);
    });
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
