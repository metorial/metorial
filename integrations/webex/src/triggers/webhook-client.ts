import { createApiServiceError } from 'slates';
import { API_BASE, apiError, nextPage, pageUrl, required, segment } from '../lib/http';

const endpoint = '/webhooks';

export class WebexWebhookClient {
  constructor(private readonly token: string) {}

  private async request(method: 'GET' | 'POST' | 'DELETE', url: string, data?: object) {
    // Both the request and response can contain webhook signing secrets. Do not trace either.
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${required(this.token, 'access token')}`,
          Accept: 'application/json',
          ...(data && { 'Content-Type': 'application/json' })
        },
        body: data && JSON.stringify(data),
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000)
      });
    } catch (error) {
      throw apiError(error, 'webhook management');
    }
    if (response.status !== (method === 'DELETE' ? 204 : 200)) {
      await response.body?.cancel().catch(() => undefined);
      throw apiError({ response: { status: response.status } }, 'webhook management');
    }
    return response;
  }

  private async json(response: Response): Promise<unknown> {
    const reader = response.body?.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let raw = '';
    let length = 0;
    try {
      if (!reader) throw createApiServiceError('Webex did not return a webhook receipt.');
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return JSON.parse(raw + decoder.decode());
        length += chunk.value.byteLength;
        if (length > 1024 * 1024)
          throw createApiServiceError('Webex webhook receipt exceeded 1 MiB.');
        raw += decoder.decode(chunk.value, { stream: true });
      }
    } catch (error) {
      throw apiError(error, 'webhook receipt');
    } finally {
      if (reader) {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    }
  }

  async create(targetUrl: string, secret: string, name: string) {
    return this.json(
      await this.request('POST', `${API_BASE}${endpoint}`, {
        name,
        resource: 'messages',
        event: 'created',
        targetUrl,
        secret
      })
    );
  }

  async get(id: string) {
    return this.json(await this.request('GET', `${API_BASE}${endpoint}/${segment(id)}`));
  }

  async list(cursor?: string) {
    const url = cursor ? pageUrl(cursor, endpoint).href : `${API_BASE}${endpoint}?max=100`;
    const response = await this.request('GET', url);
    return {
      data: await this.json(response),
      next: nextPage(Object.fromEntries(response.headers), endpoint)
    };
  }

  async delete(id: string) {
    await this.request('DELETE', `${API_BASE}${endpoint}/${segment(id)}`);
  }
}
