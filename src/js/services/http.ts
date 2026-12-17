/**
 * Lightweight fetch-based HTTP client replacing axios.
 * Supports GET/HEAD/DELETE/POST/PUT, query params, JSON payloads, timeout + AbortSignal,
 * and axios-compatible response/error shapes (`response.data`, `error.response.status`, `error.code`).
 */

interface HttpConfig {
  headers?: Record<string, string | undefined>;
  params?: Record<string, unknown>;
  timeout?: number;
  signal?: AbortSignal;
}

interface HttpResponse<T = any> {
  data: T;
  status: number;
  statusText: string;
  headers: Headers;
}

interface HttpError extends Error {
  code?: string;
  status?: number;
  response?: HttpResponse;
}

const buildUrl = (url: string, params?: Record<string, unknown>): string => {
  if (!params) return url;
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null) search.append(key, String(item));
      }
    } else {
      search.append(key, String(value));
    }
  }
  const qs = search.toString();
  if (!qs) return url;
  return url + (url.includes('?') ? '&' : '?') + qs;
};

const parseResponseBody = async (res: Response, method: string): Promise<any> => {
  if (method === 'HEAD' || res.status === 204) return '';
  const text = await res.text();
  if (!text) return '';
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('json') || text.startsWith('{') || text.startsWith('[')) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text;
};

const request = async <T = any>(
  method: string,
  url: string,
  data?: unknown,
  config: HttpConfig = {}
): Promise<HttpResponse<T>> => {
  const fullUrl = buildUrl(url, config.params);
  const headers: Record<string, string> = {};
  if (config.headers) {
    for (const [k, v] of Object.entries(config.headers)) {
      if (v !== undefined) headers[k] = v;
    }
  }

  let body: BodyInit | undefined;
  if (data !== undefined && data !== null) {
    if (
      typeof data === 'string' ||
      data instanceof URLSearchParams ||
      data instanceof FormData ||
      data instanceof Blob
    ) {
      body = data;
    } else {
      body = JSON.stringify(data);
      const hasContentType = Object.keys(headers).some((k) => k.toLowerCase() === 'content-type');
      if (!hasContentType) headers['Content-Type'] = 'application/json';
    }
  }

  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  let signal = config.signal;

  if (config.timeout && config.timeout > 0) {
    controller = new AbortController();
    const onExternalAbort = () => controller?.abort();
    if (config.signal) {
      if (config.signal.aborted) {
        controller.abort();
      } else {
        config.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    signal = controller.signal;
    timer = setTimeout(() => {
      timedOut = true;
      controller?.abort();
    }, config.timeout);
  }

  try {
    const res = await fetch(fullUrl, { method, headers, body, signal });
    const parsed = await parseResponseBody(res, method);
    const response: HttpResponse<T> = {
      data: parsed,
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    };

    if (!res.ok) {
      const err: HttpError = new Error(`Request failed with status code ${res.status}`);
      err.code = res.status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST';
      err.status = res.status;
      err.response = response;
      throw err;
    }

    return response;
  } catch (err: any) {
    if (timedOut) {
      const timeoutErr: HttpError = new Error(`timeout of ${config.timeout}ms exceeded`);
      timeoutErr.code = 'ECONNABORTED';
      throw timeoutErr;
    }
    if (err?.name === 'AbortError' || config.signal?.aborted) {
      const cancelErr: HttpError = new Error('canceled');
      cancelErr.name = 'CanceledError';
      cancelErr.code = 'ERR_CANCELED';
      throw cancelErr;
    }
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const http = {
  get: <T = any>(url: string, config?: HttpConfig) => request<T>('GET', url, undefined, config),
  head: <T = any>(url: string, config?: HttpConfig) => request<T>('HEAD', url, undefined, config),
  delete: <T = any>(url: string, config?: HttpConfig) => request<T>('DELETE', url, undefined, config),
  post: <T = any>(url: string, data?: unknown, config?: HttpConfig) => request<T>('POST', url, data, config),
  put: <T = any>(url: string, data?: unknown, config?: HttpConfig) => request<T>('PUT', url, data, config),
};

export default http;
