/** The cursor of the next page in Sentry's `Link` header, if there is one. */
export let nextCursor = (link: string | undefined): string | undefined => {
  let next = link?.split(/,\s*(?=<)/).find(part => /;\s*rel="next"(?:\s*;|$)/.test(part));
  if (!next || !/;\s*results="true"(?:\s*;|$)/.test(next)) return undefined;
  return /;\s*cursor="([^"]+)"/.exec(next)?.[1];
};
