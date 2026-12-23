type BlockChildrenClient = {
  getBlockChildren: (
    blockId: string,
    startCursor?: string
  ) => Promise<{
    results: any[];
    next_cursor: string | null;
    has_more: boolean;
  }>;
};

export let getNotionBlockTree = async (
  client: BlockChildrenClient,
  blockId: string,
  options: { includeSubpages?: boolean } = {}
): Promise<any[]> => {
  let { includeSubpages = true } = options;
  let blocks: any[] = [];
  let startCursor: string | undefined;

  do {
    let page = await client.getBlockChildren(blockId, startCursor);
    blocks.push(...page.results);
    startCursor = page.has_more && page.next_cursor ? page.next_cursor : undefined;
  } while (startCursor);

  let tree: any[] = [];
  for (let block of blocks) {
    let isSubpage = block?.type === 'child_page' || block?.type === 'child_database';
    if (
      block?.has_children === true &&
      typeof block.id === 'string' &&
      (includeSubpages || !isSubpage)
    ) {
      tree.push({
        ...block,
        children: await getNotionBlockTree(client, block.id, options)
      });
    } else {
      tree.push(block);
    }
  }

  return tree;
};
