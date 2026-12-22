import axios from 'axios';
import { z } from 'zod';
import type { AircallAuth } from '../lib/client';
import { fail, parseNativeJson, upstream } from '../lib/contracts';
import { protectedAdapter } from '../lib/transport';

export const hookId = z.uuid();

export class AircallWebhookClient {
  private readonly http;

  constructor(auth: AircallAuth) {
    // Use an untraced client: webhook receipts contain provider-issued verification tokens.
    this.http = axios.create({
      adapter: protectedAdapter(auth),
      baseURL: 'https://api.aircall.io/v1',
      allowAbsoluteUrls: false,
      maxRedirects: 0,
      maxContentLength: 1024 * 1024,
      timeout: 15_000,
      headers: {
        Authorization: `${auth.authType === 'basic' ? 'Basic' : 'Bearer'} ${auth.token}`
      },
      transformResponse: [parseNativeJson]
    });
  }

  private async request(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    status: number,
    data?: unknown,
    params?: object
  ): Promise<unknown> {
    try {
      const response = await this.http.request({ method, url: path, data, params });
      if (response.status !== status)
        fail('Aircall returned an unexpected webhook API status.');
      return response.data;
    } catch (error) {
      throw upstream(error, 'webhook management');
    }
  }

  create(url: string, events: readonly string[], name: string) {
    return this.request('POST', '/webhooks', 201, { url, custom_name: name, events });
  }

  get(id: string) {
    if (!hookId.safeParse(id).success) return fail('Invalid Aircall webhook ID.');
    return this.request('GET', `/webhooks/${id}`, 200);
  }

  list(page: number) {
    return this.request('GET', '/webhooks', 200, undefined, { page, per_page: 50 });
  }

  async delete(id: string) {
    if (!hookId.safeParse(id).success) return fail('Invalid Aircall webhook ID.');
    await this.request('DELETE', `/webhooks/${id}`, 204);
  }
}
