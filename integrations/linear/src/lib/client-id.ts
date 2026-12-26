import { z } from 'zod';

/** The `id` input of every tool that creates something. */
export let clientIdInput = (what: string, note = '') =>
  z.uuidv4().optional().describe(`UUID v4 to use as the ID of the new ${what}${note}`);
