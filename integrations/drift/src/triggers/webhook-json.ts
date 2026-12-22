const dataIds = new Set(['id', 'orgId', 'conversationId', 'contactId', 'inboxId']);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

// Native parsing validates the entire document. Walk its structure separately
// to read just the original ID tokens; Node 20 has no JSON reviver source.
export const parseDriftWebhookJson = (source: string): unknown => {
  const parsed: unknown = JSON.parse(source);
  if (!isRecord(parsed)) return parsed;

  let index = 0;
  const whitespace = /[\t\n\r ]*/y;
  const primitive = /[^,\]}\t\n\r ]+/y;
  const skipSpace = () => {
    whitespace.lastIndex = index;
    whitespace.exec(source);
    index = whitespace.lastIndex;
  };
  const skipString = () => {
    index++; // opening quote
    while (source[index] !== '"') {
      index += source[index] === '\\' ? 2 : 1;
    }
    index++;
  };
  const skipValue = () => {
    if (source[index] === '"') {
      skipString();
    } else if (source[index] === '{' || source[index] === '[') {
      let depth = 1;
      index++;
      while (depth) {
        const char = source[index];
        if (char === '"') {
          skipString();
          continue;
        }
        if (char === '{' || char === '[') depth++;
        if (char === '}' || char === ']') depth--;
        index++;
      }
    } else {
      primitive.lastIndex = index;
      primitive.exec(source);
      index = primitive.lastIndex;
    }
  };
  const visitObject = (visit: (key: string, start: number, end: number) => void) => {
    index++; // opening brace
    skipSpace();
    while (source[index] !== '}') {
      const keyStart = index;
      skipString();
      const key: string = JSON.parse(source.slice(keyStart, index));
      skipSpace();
      index++; // colon
      skipSpace();
      const start = index;
      skipValue();
      visit(key, start, index);
      skipSpace();
      if (source[index] === ',') index++;
      skipSpace();
    }
  };

  let dataStart = 0;
  let orgIdToken: string | undefined;
  skipSpace();
  visitObject((key, start, end) => {
    if (key === 'orgId' && typeof parsed.orgId === 'number')
      orgIdToken = source.slice(start, end);
    if (key === 'data') dataStart = start;
  });
  if (orgIdToken !== undefined) parsed.orgId = orgIdToken;
  const data = parsed.data;
  if (isRecord(data)) {
    index = dataStart;
    const tokens = new Map<string, string>();
    // Keep native JSON's last-occurrence semantics for duplicate keys.
    visitObject((key, start, end) => {
      if (dataIds.has(key) && typeof data[key] === 'number') {
        tokens.set(key, source.slice(start, end));
      }
    });
    for (const [key, token] of tokens) data[key] = token;
  }
  return parsed;
};
