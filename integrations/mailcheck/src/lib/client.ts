import { buildApiServiceError, createAuthenticatedAxios, parseWithServiceError } from 'slates';
import { z } from 'zod';

const batchOperationName = z.string().regex(/^operations\/[A-Za-z0-9_-]{1,245}$/);

export interface VerificationResult {
  email: string;
  trustRate?: number;
  mxExists?: boolean;
  smtpExists?: boolean;
  isNotSmtpCatchAll?: boolean;
  isNotDisposable?: boolean;
  gravatar?: {
    entries?: Array<{
      profileUrl?: string;
      preferredUsername?: string;
      accounts?: Array<{
        domain?: string;
        shortname?: string;
        username?: string;
        userid?: string;
        url?: string;
        verified?: string;
      }>;
    }>;
  };
  githubUsername?: string;
  facebook?: {
    id?: string;
    name?: string;
  };
}

export interface OperationMetadata {
  totalCount?: number;
  processedCount?: number;
  freeLimitReached?: boolean;
  createTime?: string;
}

export interface OperationResult {
  error?: {
    code?: number;
    message?: string;
  };
  code?: number;
  message?: string;
  response?: {
    url?: string;
  };
}

export interface Operation extends Pick<OperationResult, 'error' | 'response'> {
  name: string;
  done?: boolean;
  metadata?: OperationMetadata;
  result?: OperationResult;
}

export interface ListOperationsResponse {
  operations: Operation[];
  nextPageToken?: string;
}

export class Client {
  private axios: ReturnType<typeof createAuthenticatedAxios>;

  constructor(config: { token: string }) {
    this.axios = createAuthenticatedAxios({
      baseURL: 'https://api.mailcheck.co/v1',
      authHeader: { value: `Bearer ${config.token}` },
      errorAdapter: error =>
        buildApiServiceError(error, {
          providerLabel: 'Mailcheck',
          reason: 'mailcheck_api_error'
        })
    });
  }

  async verifySingleEmail(email: string): Promise<VerificationResult> {
    let response = await this.axios.post<VerificationResult>('/singleEmail:check', { email });
    return response.data;
  }

  async createBatchCheck(emails: string[]): Promise<Operation> {
    let response = await this.axios.post<Operation>('/emails:check', { emails });
    return response.data;
  }

  async listOperations(params?: {
    pageSize?: number;
    pageToken?: string;
  }): Promise<ListOperationsResponse> {
    let response = await this.axios.get<ListOperationsResponse>('/emails/operations', {
      params: {
        page_size: params?.pageSize,
        page_token: params?.pageToken
      }
    });
    return response.data;
  }

  async getOperationStatus(operationName: string): Promise<Operation> {
    const name = operationName.trim().replace(/^operation\//, 'operations/');
    const canonicalName = parseWithServiceError(
      batchOperationName,
      name.startsWith('operations/') ? name : `operations/${name}`,
      'Provide the Mailcheck batch operation name from Create Batch Check or List Batch Operations.'
    );
    let response = await this.axios.get<Operation>(
      `/emails/operations/${canonicalName.slice('operations/'.length)}`
    );
    const operation = response.data;
    // The OpenAPI schema has top-level fields; older responses nest them under result.
    if (operation && !operation.result && (operation.error || operation.response)) {
      return {
        ...operation,
        result: { error: operation.error, response: operation.response }
      };
    }
    return operation;
  }
}
