import axios from 'axios';
import { describe, expect, it } from 'vitest';
import { type AxiosUrlConfig, buildAxiosRequestUrl, isAbsoluteRequestUrl } from './url';

let axiosRequestUrl = (config: AxiosUrlConfig) => {
  let uri = axios.getUri(config);
  try {
    return new URL(uri).toString();
  } catch {
    return uri;
  }
};

describe('isAbsoluteRequestUrl', () => {
  it.each([
    ['https://api.example.test/x', true],
    ['HTTP://api.example.test', true],
    ['//evil.test/x', true],
    ['git+ssh://host/repo', true],
    ['/items', false],
    ['items', false],
    ['https:/evil.test', false],
    ['mailto:me@example.test', false],
    ['', false]
  ])('%s -> %s', (url, expected) => {
    expect(isAbsoluteRequestUrl(url)).toBe(expected);
  });
});

describe('buildAxiosRequestUrl', () => {
  let cases: [string, AxiosUrlConfig, string][] = [
    [
      'relative path onto base path',
      { baseURL: 'https://api.example.test/v1', url: 'items' },
      'https://api.example.test/v1/items'
    ],
    [
      'leading slash keeps the base path',
      { baseURL: 'https://api.example.test/v1', url: '/items' },
      'https://api.example.test/v1/items'
    ],
    [
      'trailing slash on base',
      { baseURL: 'https://api.example.test/v1/', url: '/items' },
      'https://api.example.test/v1/items'
    ],
    [
      'base without path',
      { baseURL: 'https://api.example.test', url: 'items/1' },
      'https://api.example.test/items/1'
    ],
    [
      'empty url uses the base',
      { baseURL: 'https://api.example.test/v1', url: '' },
      'https://api.example.test/v1'
    ],
    [
      'absolute url with default allowAbsoluteUrls',
      { baseURL: 'https://api.example.test/v1', url: 'https://other.test/x?a=1' },
      'https://other.test/x?a=1'
    ],
    [
      'absolute url with allowAbsoluteUrls true',
      {
        baseURL: 'https://api.example.test/v1',
        url: 'https://api.example.test/v1/items?page=2',
        allowAbsoluteUrls: true
      },
      'https://api.example.test/v1/items?page=2'
    ],
    [
      'allowAbsoluteUrls false forces the join',
      {
        baseURL: 'https://api.example.test/v1',
        url: 'https://api.example.test/v1/items?page=2',
        allowAbsoluteUrls: false
      },
      'https://api.example.test/v1/https://api.example.test/v1/items?page=2'
    ],
    [
      'allowAbsoluteUrls false joins protocol-relative urls',
      {
        baseURL: 'https://api.example.test/v1',
        url: '//evil.test/x',
        allowAbsoluteUrls: false
      },
      'https://api.example.test/v1/evil.test/x'
    ],
    [
      'no baseURL keeps an absolute url',
      { url: 'https://other.test/x', allowAbsoluteUrls: false },
      'https://other.test/x'
    ],
    [
      'no baseURL and relative url is returned as is',
      { url: 'relative/path' },
      'relative/path'
    ]
  ];

  it.each(cases)('%s', (_name, config, expected) => {
    expect(buildAxiosRequestUrl(config)).toBe(expected);
    expect(buildAxiosRequestUrl(config)).toBe(axiosRequestUrl(config));
  });
});
