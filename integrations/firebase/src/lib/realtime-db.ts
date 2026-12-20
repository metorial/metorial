import { createAxios } from '@slates/provider';
import { firebaseServiceError, withFirebaseApiError } from './errors';

let hasControlChars = (value: string): boolean => {
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

let normalizeDatabasePath = (path: string): string => {
  let trimmed = String(path ?? '')
    .replace(/^\//, '')
    .replace(/\/$/, '');
  if (hasControlChars(trimmed) || trimmed.includes('\\')) {
    throw firebaseServiceError(
      'Invalid database path: must not contain backslashes or control characters.'
    );
  }
  if (!trimmed) return '/';
  let segments = trimmed.split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) {
    throw firebaseServiceError(
      'Invalid database path: segments must not be empty, "." or "..".'
    );
  }
  return `/${segments.map(encodeURIComponent).join('/')}`;
};

let allowedDatabaseHostSuffixes = ['.firebaseio.com', '.firebasedatabase.app'];

let normalizeDatabaseUrl = (value: string): string => {
  let invalid = () =>
    firebaseServiceError(
      'Invalid databaseUrl: must be an https Realtime Database URL such as https://<DATABASE_NAME>.firebaseio.com or https://<DATABASE_NAME>.<REGION>.firebasedatabase.app.'
    );

  let url: URL;
  try {
    url = new URL(String(value ?? '').trim());
  } catch {
    throw invalid();
  }

  let host = url.hostname.toLowerCase();
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    (url.pathname !== '' && url.pathname !== '/') ||
    !allowedDatabaseHostSuffixes.some(suffix => host.endsWith(suffix))
  ) {
    throw invalid();
  }

  return `https://${host}`;
};

export class RealtimeDbClient {
  private token: string;
  private databaseUrl: string;
  private axiosInstance;

  constructor(params: { token: string; databaseUrl: string }) {
    this.token = params.token;
    this.databaseUrl = normalizeDatabaseUrl(params.databaseUrl);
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
