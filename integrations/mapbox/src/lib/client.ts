import {
  buildApiServiceError,
  createApiServiceError,
  createAuthenticatedAxios,
  getResponseHeaderValue,
  isApiErrorRecord
} from 'slates';

const mapboxOrigin = 'https://api.mapbox.com';
const validJobsCursor = (cursor: string) => cursor.length > 0 && cursor.length <= 512;
const invalidJobsLink = () =>
  createApiServiceError('Mapbox returned an invalid tileset job continuation link.');

const nextJobsCursor = (link: string | undefined, path: string): string | null => {
  if (!link) return null;
  const isNext = (parameters: string) => {
    const relation = /;\s*rel\s*=\s*(?:"([^"]*)"|([^;,\s]+))/i.exec(parameters);
    return (relation?.[1] ?? relation?.[2])?.split(/\s+/).includes('next') ?? false;
  };
  const [target, ambiguous] = Array.from(link.matchAll(/<([^<>]+)>\s*([^,<]*)/g))
    .filter(match => isNext(match[2] ?? ''))
    .map(match => match[1]);
  if (!target) {
    if (isNext(link)) throw invalidJobsLink();
    return null;
  }
  if (ambiguous) throw invalidJobsLink();
  let url: URL;
  try {
    url = new URL(target, `${mapboxOrigin}${path}`);
  } catch {
    throw invalidJobsLink();
  }
  if (
    url.origin !== mapboxOrigin ||
    url.pathname !== path ||
    url.username ||
    url.password ||
    url.hash
  )
    throw invalidJobsLink();
  const [cursor, duplicate] = url.searchParams.getAll('start');
  if (cursor === undefined || !validJobsCursor(cursor) || duplicate !== undefined)
    throw invalidJobsLink();
  return cursor;
};

export class MapboxClient {
  private http: ReturnType<typeof createAuthenticatedAxios>;
  private token: string;
  private username: string;

  constructor(config: { token: string; username: string }) {
    this.token = config.token;
    this.username = config.username;
    this.http = createAuthenticatedAxios({
      baseURL: mapboxOrigin,
      timeout: 30000,
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'Mapbox',
          reason: 'mapbox_api_error',
          extractUpstreamCode: (_error, response) =>
            isApiErrorRecord(response?.data) && typeof response.data.code === 'string'
              ? response.data.code
              : undefined
        })
    });
    this.http.interceptors.response.use(response => {
      if (
        /^\/(directions|directions-matrix|matching|optimized-trips)\//.test(
          response.config.url ?? ''
        ) &&
        typeof response.data?.code === 'string' &&
        response.data.code !== 'Ok'
      ) {
        throw createApiServiceError(
          `Mapbox could not complete the routing request: ${response.data.message || response.data.code}`,
          { upstreamStatus: response.status, upstreamCode: response.data.code }
        );
      }
      return response;
    });
  }

  private params(extra?: Record<string, any>): Record<string, any> {
    return { access_token: this.token, ...extra };
  }

  // ── Styles API ──

  async listStyles(options?: { sortby?: string; limit?: number }) {
    let response = await this.http.get(`/styles/v1/${this.username}`, {
      params: this.params({
        sortby: options?.sortby,
        limit: options?.limit
      })
    });
    return response.data;
  }

  async getStyle(styleId: string, options?: { draft?: boolean }) {
    let url = `/styles/v1/${this.username}/${styleId}`;
    if (options?.draft) url += '/draft';
    let response = await this.http.get(url, {
      params: this.params()
    });
    return response.data;
  }

  async createStyle(style: Record<string, any>) {
    let response = await this.http.post(`/styles/v1/${this.username}`, style, {
      params: this.params()
    });
    return response.data;
  }

  async updateStyle(styleId: string, style: Record<string, any>) {
    let currentStyle = await this.getStyle(styleId);
    let update = { ...currentStyle, ...style, created: undefined, modified: undefined };
    let response = await this.http.patch(`/styles/v1/${this.username}/${styleId}`, update, {
      params: this.params()
    });
    return response.data;
  }

  async deleteStyle(styleId: string) {
    await this.http.delete(`/styles/v1/${this.username}/${styleId}`, {
      params: this.params()
    });
  }

  // ── Datasets API ──

  async listDatasets(options?: { limit?: number }) {
    let response = await this.http.get(`/datasets/v1/${this.username}`, {
      params: this.params({ limit: options?.limit })
    });
    return response.data;
  }

  async getDataset(datasetId: string) {
    let response = await this.http.get(`/datasets/v1/${this.username}/${datasetId}`, {
      params: this.params()
    });
    return response.data;
  }

  async createDataset(data: { name?: string; description?: string }) {
    let response = await this.http.post(`/datasets/v1/${this.username}`, data, {
      params: this.params()
    });
    return response.data;
  }

  async updateDataset(datasetId: string, data: { name?: string; description?: string }) {
    let response = await this.http.patch(`/datasets/v1/${this.username}/${datasetId}`, data, {
      params: this.params()
    });
    return response.data;
  }

  async deleteDataset(datasetId: string) {
    await this.http.delete(`/datasets/v1/${this.username}/${datasetId}`, {
      params: this.params()
    });
  }

  async listFeatures(datasetId: string, options?: { limit?: number; start?: string }) {
    let response = await this.http.get(`/datasets/v1/${this.username}/${datasetId}/features`, {
      params: this.params({ limit: options?.limit, start: options?.start })
    });
    return response.data;
  }

  async getFeature(datasetId: string, featureId: string) {
    let response = await this.http.get(
      `/datasets/v1/${this.username}/${datasetId}/features/${featureId}`,
      { params: this.params() }
    );
    return response.data;
  }

  async upsertFeature(datasetId: string, featureId: string, feature: Record<string, any>) {
    let response = await this.http.put(
      `/datasets/v1/${this.username}/${datasetId}/features/${featureId}`,
      feature,
      { params: this.params() }
    );
    return response.data;
  }

  async deleteFeature(datasetId: string, featureId: string) {
    await this.http.delete(
      `/datasets/v1/${this.username}/${datasetId}/features/${featureId}`,
      { params: this.params() }
    );
  }

  // ── Geocoding API ──

  async forwardGeocode(
    searchText: string,
    options?: {
      autocomplete?: boolean;
      bbox?: string;
      country?: string;
      language?: string;
      limit?: number;
      proximity?: string;
      types?: string;
      fuzzyMatch?: boolean;
      worldview?: string;
      endpoint?: string;
    }
  ) {
    let endpoint = options?.endpoint || 'mapbox.places';
    let response = await this.http.get(
      `/geocoding/v5/${endpoint}/${encodeURIComponent(searchText)}.json`,
      {
        params: this.params({
          autocomplete: options?.autocomplete,
          bbox: options?.bbox,
          country: options?.country,
          language: options?.language,
          limit: options?.limit,
          proximity: options?.proximity,
          types: options?.types,
          fuzzyMatch: options?.fuzzyMatch,
          worldview: options?.worldview
        })
      }
    );
    return response.data;
  }

  async reverseGeocode(
    longitude: number,
    latitude: number,
    options?: {
      country?: string;
      language?: string;
      limit?: number;
      types?: string;
      worldview?: string;
      endpoint?: string;
    }
  ) {
    let endpoint = options?.endpoint || 'mapbox.places';
    let response = await this.http.get(
      `/geocoding/v5/${endpoint}/${longitude},${latitude}.json`,
      {
        params: this.params({
          country: options?.country,
          language: options?.language,
          limit: options?.limit,
          types: options?.types,
          worldview: options?.worldview
        })
      }
    );
    return response.data;
  }

  // ── Geocoding v6 API ──

  async geocodeV6(options: {
    mode: 'forward' | 'reverse';
    searchText?: string;
    longitude?: number;
    latitude?: number;
    addressNumber?: string;
    street?: string;
    place?: string;
    region?: string;
    postcode?: string;
    country?: string;
    language?: string;
    limit?: number;
    types?: string;
    proximity?: string;
    bbox?: string;
    autocomplete?: boolean;
    worldview?: string;
  }) {
    let forward = options.mode === 'forward';
    let response = await this.http.get(`/search/geocode/v6/${options.mode}`, {
      params: this.params({
        q: forward ? options.searchText : undefined,
        longitude: forward ? undefined : options.longitude,
        latitude: forward ? undefined : options.latitude,
        address_number: forward ? options.addressNumber : undefined,
        street: forward ? options.street : undefined,
        place: forward ? options.place : undefined,
        region: forward ? options.region : undefined,
        postcode: forward ? options.postcode : undefined,
        country: options.country,
        language: options.language,
        limit: options.limit,
        types: options.types,
        proximity: forward ? options.proximity : undefined,
        bbox: forward ? options.bbox : undefined,
        autocomplete: forward ? options.autocomplete : undefined,
        worldview: options.worldview
      })
    });
    return response.data;
  }

  // ── Directions API ──

  async getDirections(
    profile: string,
    coordinates: string,
    options?: {
      alternatives?: boolean;
      geometries?: string;
      overview?: string;
      steps?: boolean;
      language?: string;
      annotations?: string;
      bannerInstructions?: boolean;
      voiceInstructions?: boolean;
      exclude?: string;
      waypoints?: string;
    }
  ) {
    let response = await this.http.get(`/directions/v5/mapbox/${profile}/${coordinates}`, {
      params: this.params({
        alternatives: options?.alternatives,
        geometries: options?.geometries || 'geojson',
        overview: options?.overview || 'full',
        steps: options?.steps,
        language: options?.language,
        annotations: options?.annotations,
        banner_instructions: options?.bannerInstructions,
        voice_instructions: options?.voiceInstructions,
        exclude: options?.exclude,
        waypoints: options?.waypoints
      })
    });
    return response.data;
  }

  // ── Static Images API ──

  getStaticImageUrl(options: {
    styleId: string;
    longitude: number;
    latitude: number;
    zoom: number;
    width: number;
    height: number;
    bearing?: number;
    pitch?: number;
    retina?: boolean;
    overlay?: string;
    styleOwner?: string;
    padding?: string;
    attribution?: boolean;
    logo?: boolean;
    format?: 'png' | 'jpeg' | 'webp';
  }): string {
    let owner = options.styleOwner || this.username;
    let bearing = options.bearing ?? 0;
    let pitch = options.pitch ?? 0;
    let retinaStr = options.retina ? '@2x' : '';
    let overlayPart = options.overlay || '';
    let overlaySegment = overlayPart ? `${overlayPart}/` : '';
    let params = new URLSearchParams();
    params.set('access_token', this.token);
    if (options.attribution === false) params.set('attribution', 'false');
    if (options.logo === false) params.set('logo', 'false');
    if (options.padding) params.set('padding', options.padding);
    let format = options.format ? `.${options.format}` : '';
    return `https://api.mapbox.com/styles/v1/${owner}/${options.styleId}/static/${overlaySegment}${options.longitude},${options.latitude},${options.zoom},${bearing},${pitch}/${options.width}x${options.height}${retinaStr}${format}?${params.toString()}`;
  }

  // ── Isochrone API ──

  async getIsochrone(
    profile: string,
    longitude: number,
    latitude: number,
    options: {
      contoursMinutes?: string;
      contoursMeters?: string;
      contoursColors?: string;
      polygons?: boolean;
      denoise?: number;
      generalize?: number;
    }
  ) {
    let response = await this.http.get(
      `/isochrone/v1/mapbox/${profile}/${longitude},${latitude}`,
      {
        params: this.params({
          contours_minutes: options.contoursMinutes,
          contours_meters: options.contoursMeters,
          contours_colors: options.contoursColors,
          polygons: options.polygons,
          denoise: options.denoise,
          generalize: options.generalize
        })
      }
    );
    return response.data;
  }

  // ── Matrix API ──

  async getMatrix(
    profile: string,
    coordinates: string,
    options?: {
      sources?: string;
      destinations?: string;
      annotations?: string;
      fallbackSpeed?: number;
    }
  ) {
    let response = await this.http.get(
      `/directions-matrix/v1/mapbox/${profile}/${coordinates}`,
      {
        params: this.params({
          sources: options?.sources,
          destinations: options?.destinations,
          annotations: options?.annotations || 'duration,distance',
          fallback_speed: options?.fallbackSpeed
        })
      }
    );
    return response.data;
  }

  // ── Map Matching API ──

  async matchTrace(
    profile: string,
    coordinates: string,
    options?: {
      geometries?: string;
      overview?: string;
      steps?: boolean;
      annotations?: string;
      timestamps?: string;
      radiuses?: string;
      tidy?: boolean;
      language?: string;
    }
  ) {
    let response = await this.http.get(`/matching/v5/mapbox/${profile}/${coordinates}`, {
      params: this.params({
        geometries: options?.geometries || 'geojson',
        overview: options?.overview || 'full',
        steps: options?.steps,
        annotations: options?.annotations,
        timestamps: options?.timestamps,
        radiuses: options?.radiuses,
        tidy: options?.tidy,
        language: options?.language
      })
    });
    return response.data;
  }

  // ── Optimization API ──

  async getOptimizedTrip(
    profile: string,
    coordinates: string,
    options?: {
      geometries?: string;
      overview?: string;
      steps?: boolean;
      annotations?: string;
      language?: string;
      source?: string;
      destination?: string;
      roundtrip?: boolean;
      distributions?: string;
    }
  ) {
    if (
      options?.roundtrip === false &&
      (options.source === 'any' || options.destination === 'any')
    ) {
      throw createApiServiceError(
        'Non-roundtrip optimization requires source "first" and destination "last".'
      );
    }
    let response = await this.http.get(
      `/optimized-trips/v1/mapbox/${profile}/${coordinates}`,
      {
        params: this.params({
          geometries: options?.geometries || 'geojson',
          overview: options?.overview || 'full',
          steps: options?.steps,
          annotations: options?.annotations,
          language: options?.language,
          source: options?.source ?? (options?.roundtrip === false ? 'first' : undefined),
          destination:
            options?.destination ?? (options?.roundtrip === false ? 'last' : undefined),
          roundtrip: options?.roundtrip,
          distributions: options?.distributions
        })
      }
    );
    return response.data;
  }

  // ── Tilequery API ──

  async tilequery(
    tilesetId: string,
    longitude: number,
    latitude: number,
    options?: {
      radius?: number;
      limit?: number;
      layers?: string;
      dedupe?: boolean;
      geometry?: string;
    }
  ) {
    let response = await this.http.get(
      `/v4/${tilesetId}/tilequery/${longitude},${latitude}.json`,
      {
        params: this.params({
          radius: options?.radius,
          limit: options?.limit,
          layers: options?.layers,
          dedupe: options?.dedupe,
          geometry: options?.geometry
        })
      }
    );
    return response.data;
  }

  // ── Tokens API ──

  async listTokens() {
    let response = await this.http.get(`/tokens/v2/${this.username}`, {
      params: this.params()
    });
    return response.data;
  }

  async createToken(data: { note?: string; scopes: string[]; allowedUrls?: string[] }) {
    let response = await this.http.post(`/tokens/v2/${this.username}`, data, {
      params: this.params()
    });
    return response.data;
  }

  async updateToken(
    tokenId: string,
    data: {
      note?: string;
      scopes?: string[];
      allowedUrls?: string[];
    }
  ) {
    let response = await this.http.patch(`/tokens/v2/${this.username}/${tokenId}`, data, {
      params: this.params()
    });
    return response.data;
  }

  async deleteToken(tokenId: string) {
    await this.http.delete(`/tokens/v2/${this.username}/${tokenId}`, {
      params: this.params()
    });
  }

  async validateToken(tokenToValidate?: string) {
    let response = await this.http.get('/tokens/v2', {
      params: { access_token: tokenToValidate || this.token }
    });
    return response.data;
  }

  async listScopes() {
    let response = await this.http.get(`/scopes/v1/${this.username}`, {
      params: this.params()
    });
    return response.data;
  }

  // ── Uploads API ──

  async listUploads(options?: { reverse?: boolean; limit?: number }) {
    let response = await this.http.get(`/uploads/v1/${this.username}`, {
      params: this.params({
        reverse: options?.reverse,
        limit: options?.limit
      })
    });
    return response.data;
  }

  async getUpload(uploadId: string) {
    let response = await this.http.get(`/uploads/v1/${this.username}/${uploadId}`, {
      params: this.params()
    });
    return response.data;
  }

  async getUploadCredentials() {
    let response = await this.http.post(`/uploads/v1/${this.username}/credentials`, null, {
      params: this.params()
    });
    return response.data;
  }

  async createUpload(data: { tileset: string; url: string; name?: string }) {
    let response = await this.http.post(`/uploads/v1/${this.username}`, data, {
      params: this.params()
    });
    return response.data;
  }

  async deleteUpload(uploadId: string) {
    await this.http.delete(`/uploads/v1/${this.username}/${uploadId}`, {
      params: this.params()
    });
  }

  // ── Tilesets API ──

  async listTilesets(options?: {
    type?: string;
    visibility?: string;
    sortby?: string;
    limit?: number;
  }) {
    let response = await this.http.get(`/tilesets/v1/${this.username}`, {
      params: this.params({
        type: options?.type,
        visibility: options?.visibility,
        sortby: options?.sortby,
        limit: options?.limit
      })
    });
    return response.data;
  }

  async getTilesetMetadata(tilesetId: string) {
    let response = await this.http.get(`/v4/${tilesetId}.json`, {
      params: this.params()
    });
    return response.data;
  }

  async deleteTileset(tilesetId: string) {
    await this.http.delete(`/tilesets/v1/${tilesetId}`, {
      params: this.params()
    });
  }

  async getTilesetRecipe(tilesetId: string) {
    let response = await this.http.get(`/tilesets/v1/${tilesetId}/recipe`, {
      params: this.params()
    });
    return response.data;
  }

  async publishTileset(tilesetId: string) {
    let response = await this.http.post(`/tilesets/v1/${tilesetId}/publish`, null, {
      params: this.params()
    });
    return response.data;
  }

  async listTilesetJobs(tilesetId: string, options?: { stage?: string; limit?: number }) {
    let response = await this.http.get(`/tilesets/v1/${tilesetId}/jobs`, {
      params: this.params({
        stage: options?.stage,
        limit: options?.limit
      })
    });
    return response.data;
  }

  async listTilesetJobsPage(
    tilesetId: string,
    options: { limit: number; start: string | null }
  ) {
    if (
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{1,32}$/.test(tilesetId) ||
      tilesetId.split('.')[0] !== this.username
    )
      throw createApiServiceError('Choose a tileset owned by the connected Mapbox account.');
    if (options.start !== null && !validJobsCursor(options.start)) throw invalidJobsLink();
    const path = `/tilesets/v1/${tilesetId}/jobs`;
    const response = await this.http.get<unknown>(path, {
      maxRedirects: 0,
      params: this.params({ limit: options.limit, start: options.start ?? undefined })
    });
    // Reuse only the provider's cursor, never credentials or filters from a link.
    return {
      rows: response.data,
      next: nextJobsCursor(getResponseHeaderValue(response.headers, 'link'), path)
    };
  }

  // ── Fonts API ──

  async listFonts() {
    let response = await this.http.get(`/fonts/v1/${this.username}`, {
      params: this.params()
    });
    return response.data;
  }
}
