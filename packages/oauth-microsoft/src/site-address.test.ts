import { describe, expect, it } from 'vitest';
import { encodeMicrosoftGraphSiteId, encodeMicrosoftGraphSitePath } from './site-address';

describe('Microsoft Graph site addresses', () => {
  it.each([
    ['Research Lab', 'Research%20Lab'],
    ['Research%20Lab', 'Research%20Lab'],
    ['Caf%C3%A9', 'Caf%C3%A9'],
    ['100% complete', '100%25%20complete'],
    ['A%2520B', 'A%2520B']
  ])('encodes %s exactly once', (name, encoded) => {
    expect(encodeMicrosoftGraphSitePath(`/sites/${name}/`)).toBe(`sites/${encoded}`);
    for (let suffix of ['', '/', ':', ':/']) {
      expect(
        encodeMicrosoftGraphSiteId(`contoso.sharepoint.com:/sites/${name}${suffix}`)
      ).toBe(`contoso.sharepoint.com:/sites/${encoded}:`);
    }
  });

  it('preserves comma-form IDs and the root site', () => {
    let id = 'contoso.sharepoint.com,abc,def';
    expect(encodeMicrosoftGraphSiteId(id)).toBe(id);
    expect(encodeMicrosoftGraphSitePath('/')).toBe('');
  });

  it.each([
    '.',
    '..',
    '%2e.',
    '%2F',
    '%5c',
    '%00',
    '%3A',
    '%FF',
    'a//b'
  ])('rejects invalid site segment %s after decoding', segment => {
    expect(() => encodeMicrosoftGraphSitePath(`sites/${segment}`)).toThrow();
    expect(() => encodeMicrosoftGraphSiteId(`host:/sites/${segment}:`)).toThrow();
  });
});
