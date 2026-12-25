import { z } from 'zod';

/** The `id` input of every tool that creates something. */
export let clientIdInput = (what: string, readWith: string) =>
  z
    .uuidv4()
    .optional()
    .describe(
      `Optional UUID v4 to use as the ID of the new ${what}. Makes a retry safe: Linear refuses a second ${what} with the same ID. ${readWith}`
    );
