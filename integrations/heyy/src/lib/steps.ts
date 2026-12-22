import { createApiServiceError } from 'slates';

export interface Step {
  label: string;
  run: () => Promise<unknown>;
}

// Changes that need several requests are not atomic, so report how far they got.
export let runSteps = async (steps: Step[]) => {
  for (let [index, step] of steps.entries()) {
    try {
      await step.run();
    } catch (error) {
      if (index === 0) throw error;
      let labels = (list: Step[]) => list.map(s => s.label).join(', ') || 'none';
      let reason = error instanceof Error ? error.message : 'Unknown error';
      throw createApiServiceError(
        `The update was only partly applied. Applied: ${labels(steps.slice(0, index))}. Failed: ${step.label} (${reason}). Not attempted: ${labels(steps.slice(index + 1))}. Check the current record before retrying.`,
        { reason: 'heyy_partial_update' }
      );
    }
  }
};
