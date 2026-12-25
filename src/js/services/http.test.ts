// Tests generated using AI

import http from './http';

describe('Testing "http" fetch wrapper', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('GET appends query params and parses JSON response', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const res = await http.get('https://example.com/api?existing=1', {
      params: { a: 'hello', b: 2, skipped: undefined },
      headers: { Accept: 'application/json' },
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://example.com/api?existing=1&a=hello&b=2',
      expect.objectContaining({
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
    );
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ ok: true });
  });

  test('POST serialises JSON objects and sets Content-Type', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ token: 'abc' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const res = await http.post('https://example.com/login', { user: 'a' });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://example.com/login',
      expect.objectContaining({
        method: 'POST',
        body: '{"user":"a"}',
        headers: { 'Content-Type': 'application/json' },
      })
    );
    expect(res.data).toEqual({ token: 'abc' });
  });

  test('Non-2xx response throws error with axios-compatible response payload', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ errors: [{ code: 1029 }] }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await expect(http.get('https://example.com/me')).rejects.toMatchObject({
      status: 401,
      code: 'ERR_BAD_REQUEST',
      response: { status: 401, data: { errors: [{ code: 1029 }] } },
    });
  });

  test('Aborted signal rejects with ERR_CANCELED', async () => {
    const controller = new AbortController();
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      });
    });

    const p = http.head('https://example.com/ping', { signal: controller.signal });
    controller.abort();
    await expect(p).rejects.toMatchObject({ code: 'ERR_CANCELED', name: 'CanceledError' });
  });

  test('Strips null/undefined headers and drops Content-Type when there is no request body', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await http.get('https://example.com/items', {
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Plex-Token': null,
        'X-Optional': undefined,
      },
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://example.com/items',
      expect.objectContaining({
        method: 'GET',
        headers: { Accept: 'application/json' },
      })
    );
  });

  test('Parses leading-whitespace JSON responses and tags fetch network failures with ERR_NETWORK', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('\n  {"authToken":"tok-123"}', {
        status: 201,
        headers: { 'Content-Type': 'text/plain' },
      })
    );

    const res = await http.post('https://plex.tv/api/v2/home/users/u1/switch', { includeSettings: 1 });
    expect(res.status).toBe(201);
    expect(res.data).toEqual({ authToken: 'tok-123' });

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(http.get('https://example.com/down')).rejects.toMatchObject({ code: 'ERR_NETWORK' });
  });

  test('Removes external AbortSignal listener after a timed request completes', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const controller = new AbortController();
    const addSpy = vi.spyOn(controller.signal, 'addEventListener');
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

    await http.get('https://example.com/timed', { timeout: 5000, signal: controller.signal });

    expect(addSpy).toHaveBeenCalledWith('abort', expect.any(Function), { once: true });
    expect(removeSpy).toHaveBeenCalledWith('abort', addSpy.mock.calls[0][1]);
  });
});
