import { z } from 'zod';

export let baseIdInput = z
  .string()
  .regex(/^app[A-Za-z0-9]+$/, 'Must be a valid Airtable base ID (starts with app)')
  .describe(
    'Airtable base ID to operate on, typically starting with app. Use list_bases to discover accessible base IDs.'
  );
