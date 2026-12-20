import { createAxios } from '@slates/provider';
import { withFirebaseApiError } from './errors';

let hasControlChars = (value: string): boolean => {
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

let normalizeDatabasePath = (path: string): string => {
  let trimmed = String(path ?? '').replace(/^\/+/, '');
  if (/[?#\\]/.test(trimmed) || hasControlChars(trimmed) || trimmed.includes('://')) {
    throw new Error(
      'Invalid database path: must not contain ?, #, \\, control characters, or ://.'
    );
  }
  let segments = trimmed.split('/').filter(segment => segment.length > 0);
  if (segments.some(segment => segment === '.' || segment === '..')) {
    throw new Error('Invalid database path: segments must not be "." or "..".');
  }
  return segments.length ? `/${segments.map(encodeURIComponent).join('/')}` : '/';
};

export class RealtimeDbClient {
  private token: string;
  private databaseUrl: string;
  private axiosInstance;

  constructor(params: { token: string; databaseUrl: string }) {
    this.token = params.token;
    this.databaseUrl = params.databaseUrl.replace(/\/$/, '');
    this.axiosInstance = createAxios({
      baseURL: this.databaseUrl,
      allowAbsoluteUrls: false
    });
  }

  private get authParams() {
    return { access_token: this.token };
  }

  async getData(
    path: string,
    query?: {
      orderBy?: string;
      startAt?: string | number;
      endAt?: string | number;
      limitToFirst?: number;
      limitToLast?: number;
      equalTo?: string | number | boolean;
      shallow?: boolean;
    }
  ): Promise<any> {
    let params: Record<string, any> = { ...this.authParams };

    if (query?.orderBy) params.orderBy = `"${query.orderBy}"`;
    if (query?.startAt !== undefined)
      params.startAt =
        typeof query.startAt === 'string' ? `"${query.startAt}"` : query.startAt;
    if (query?.endAt !== undefined)
      params.endAt = typeof query.endAt === 'string' ? `"${query.endAt}"` : query.endAt;
    if (query?.limitToFirst) params.limitToFirst = query.limitToFirst;
    if (query?.limitToLast) params.limitToLast = query.limitToLast;
    if (query?.equalTo !== undefined)
      params.equalTo =
        typeof query.equalTo === 'string' ? `"${query.equalTo}"` : query.equalTo;
    if (query?.shallow) params.shallow = true;

    let normalizedPath = normalizeDatabasePath(path);

    let response = await withFirebaseApiError('Realtime Database get data', () =>
      this.axiosInstance.get(`${normalizedPath}.json`, {
        params
      })
    );

    return response.data;
  }

  async setData(path: string, data: any): Promise<any> {
    let normalizedPath = normalizeDatabasePath(path);

    let response = await withFirebaseApiError('Realtime Database set data', () =>
      this.axiosInstance.put(`${normalizedPath}.json`, data, {
        params: this.authParams
      })
    );

    return response.data;
  }

  async pushData(path: string, data: any): Promise<{ generatedKey: string }> {
    let normalizedPath = normalizeDatabasePath(path);

    let response = await withFirebaseApiError('Realtime Database push data', () =>
      this.axiosInstance.post(`${normalizedPath}.json`, data, {
        params: this.authParams
      })
    );

    return {
      generatedKey: response.data.name
    };
  }

  async updateData(path: string, data: Record<string, any>): Promise<any> {
    let normalizedPath = normalizeDatabasePath(path);

    let response = await withFirebaseApiError('Realtime Database update data', () =>
      this.axiosInstance.patch(`${normalizedPath}.json`, data, {
        params: this.authParams
      })
    );

    return response.data;
  }

  async deleteData(path: string): Promise<void> {
    let normalizedPath = normalizeDatabasePath(path);

    await withFirebaseApiError('Realtime Database delete data', () =>
      this.axiosInstance.delete(`${normalizedPath}.json`, {
        params: this.authParams
      })
    );
  }

  async getShallowData(path: string): Promise<Record<string, boolean> | null> {
    return this.getData(path, { shallow: true });
  }
}
