import { badRequestError, ServiceError } from '@lowerdeck/error';
import {
  API_ERROR_MAX_DETAILS,
  type ApiErrorResponse,
  buildApiServiceError,
  createApiServiceError,
  getResponseHeaderValue,
  isApiErrorRecord as isRecord,
  looksLikeHtmlErrorBody,
  pushBoundedApiErrorDetail,
  readApiErrorText,
  type SlateAxiosErrorOptions,
  truncateApiErrorMessage
} from 'slates';

// Linear error fields are strings; numeric values are not shown as details.
let readText = (value: unknown) => readApiErrorText(value, { includeNumbers: false });

let pushDetail = (details: string[], value: unknown) =>
  pushBoundedApiErrorDetail(details, value, { includeNumbers: false });

// Linear GraphQL errors look like
// { errors: [{ message, extensions: { code, userPresentableMessage } }] }.
let collectGraphQLErrorDetails = (errors: unknown, details: string[]) => {
  if (!Array.isArray(errors)) return;

  for (let item of errors) {
    if (!isRecord(item)) {
      pushDetail(details, item);
      continue;
    }

    pushDetail(details, item.message);
    pushDetail(details, item.userPresentableMessage);
    if (isRecord(item.extensions)) {
      pushDetail(details, item.extensions.userPresentableMessage);
    }
  }
};

let extractLinearDataMessage = (data: unknown) => {
  let details: string[] = [];

  if (typeof data === 'string') {
    pushDetail(details, data);
  } else if (isRecord(data)) {
    collectGraphQLErrorDetails(data.errors, details);
    pushDetail(details, data.message);
    if (isRecord(data.error)) {
      pushDetail(details, data.error.message);
    } else {
      pushDetail(details, data.error);
    }
    pushDetail(details, data.error_description);
  }

  return details.length > 0 ? truncateApiErrorMessage(details.join(' - ')) : undefined;
};

let extractGraphQLErrorCode = (data: unknown) => {
  if (!isRecord(data) || !Array.isArray(data.errors)) return undefined;

  for (let item of data.errors) {
    if (!isRecord(item)) continue;
    let code =
      readText(item.code) ??
      (isRecord(item.extensions) ? readText(item.extensions.code) : undefined);
    if (code) return code;
  }

  return undefined;
};

type RateLimit = { retryAfter?: string; rateLimitReset?: string };

// Linear limits the requests and the complexity points of an hour and sends both states with
// every answer; only a refused request has something to wait for.
let readRateLimit = (
  status: number | undefined,
  data: unknown,
  headers: unknown
): RateLimit | undefined => {
  if (status !== 429 && extractGraphQLErrorCode(data) !== 'RATELIMITED') return undefined;

  let header = (name: string) => getResponseHeaderValue(headers, name)?.slice(0, 64);
  let limits = ['Requests', 'Complexity'].flatMap(kind => {
    let reset = header(`X-RateLimit-${kind}-Reset`);
    return reset ? [{ reset, remaining: header(`X-RateLimit-${kind}-Remaining`) }] : [];
  });
  let usedUp = limits.filter(
    limit => limit.remaining !== undefined && Number(limit.remaining) <= 0
  );
  let [last] = (usedUp.length > 0 ? usedUp : limits).sort(
    (a, b) => Number(b.reset) - Number(a.reset)
  );
  let retryAfter = header('Retry-After');

  return {
    ...(retryAfter ? { retryAfter } : {}),
    ...(last ? { rateLimitReset: last.reset } : {})
  };
};

let withWaitingTime = (message: string, limit: RateLimit | undefined) => {
  let reset = new Date(Number(limit?.rateLimitReset));
  let wait = limit?.retryAfter
    ? `${limit.retryAfter}${/^\d+$/.test(limit.retryAfter) ? ' seconds' : ''}`
    : Number.isNaN(reset.getTime())
      ? undefined
      : reset.toISOString();
  return wait ? `${message.replace(/\.$/, '')}. Retry after ${wait}.` : message;
};

let addRateLimit = <T extends ServiceError<any>>(error: T, limit: RateLimit | undefined) => {
  if (limit) Object.assign(error.data, limit, { retryable: true });
  return error;
};

// createAxios stores this flattened body in SlateError baggage. Lift
// errors[].extensions.code and userPresentableMessage onto each error item and
// cap the list so the baggage keeps a small, flat shape the extractors read.
let flattenLinearErrorResponse = (data: unknown) => {
  if (!isRecord(data) || !Array.isArray(data.errors)) return data;

  return {
    ...data,
    errors: data.errors.slice(0, API_ERROR_MAX_DETAILS).map(item => {
      if (!isRecord(item)) return item;
      let extensions = isRecord(item.extensions) ? item.extensions : undefined;
      return {
        message: item.message,
        code: extensions?.code,
        userPresentableMessage: extensions?.userPresentableMessage
      };
    })
  };
};

// Only what is put into the baggage outlives createAxios, so the headers are read here.
export let linearErrorMapping = {
  extractResponseData: response => flattenLinearErrorResponse(response.data),
  mapAxiosError: ({ response }, inferred) => {
    let rateLimit = readRateLimit(response?.status, response?.data, response?.headers);
    if (!rateLimit) return inferred;
    return {
      ...inferred,
      retryable: true,
      baggage: { ...inferred.baggage, linear: rateLimit }
    };
  }
} satisfies SlateAxiosErrorOptions;

let rateLimitOf = (error: unknown): RateLimit | undefined => {
  let data = isRecord(error) && isRecord(error.data) ? error.data : undefined;
  let baggage = isRecord(data?.baggage) ? data.baggage : undefined;
  return isRecord(baggage?.linear) ? baggage.linear : undefined;
};

let fallbackMessageFor = (error: unknown, response: ApiErrorResponse | undefined) => {
  let message = error instanceof Error ? error.message.trim() : '';
  if (message && !looksLikeHtmlErrorBody(message)) return truncateApiErrorMessage(message);
  if (response?.statusText) return response.statusText;
  return message ? 'Linear returned an unexpected non-JSON error response.' : 'Unknown error';
};

export let linearServiceError = (message: string) =>
  new ServiceError(badRequestError({ message }));

// GraphQL errors returned alongside an HTTP 2xx response.
export let linearGraphQLError = (data: unknown, headers?: unknown) => {
  let rateLimit = readRateLimit(undefined, data, headers);
  let message = extractLinearDataMessage(data) ?? 'Unknown GraphQL error';

  return addRateLimit(
    createApiServiceError(
      `Linear API request failed: ${withWaitingTime(message, rateLimit)}`,
      {
        reason: 'linear_api_error',
        upstreamCode: extractGraphQLErrorCode(data)
      }
    ),
    rateLimit
  );
};

export let linearApiError = (error: unknown) => {
  let response: ApiErrorResponse | undefined;
  let rateLimit = rateLimitOf(error);

  let serviceError = buildApiServiceError(error, {
    providerLabel: 'Linear',
    reason: 'linear_api_error',
    extractResponse: (input, helpers) => {
      response = helpers.getResponseWithBody(input);
      return response;
    },
    extractMessage: input =>
      withWaitingTime(
        extractLinearDataMessage(response?.data) ?? fallbackMessageFor(input, response),
        rateLimit
      ),
    extractUpstreamCode: (_input, extractedResponse) =>
      extractGraphQLErrorCode(extractedResponse?.data)
  });
  return addRateLimit(serviceError, rateLimit);
};
