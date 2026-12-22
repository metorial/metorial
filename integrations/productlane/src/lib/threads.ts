import { z } from 'zod';

export const painLevelInput = z.enum(['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'URGENT']);
export const stateInput = z.enum(['NEW', 'PROCESSED', 'COMPLETED', 'SNOOZED', 'UNSNOOZED']);

export type ThreadState = z.infer<typeof stateInput>;

export const statusFor = (state: ThreadState) =>
  state === 'SNOOZED'
    ? 'snoozed'
    : state === 'PROCESSED' || state === 'COMPLETED'
      ? 'done'
      : 'open';

export const stateOf = (thread: { status: string; tab?: string }): ThreadState => {
  if (thread.status === 'snoozed') return 'SNOOZED';
  if (thread.status === 'done') return 'PROCESSED';
  return thread.tab === 'new' ? 'NEW' : 'UNSNOOZED';
};

export const notifyFor = (slack?: boolean, email?: boolean) =>
  slack === undefined && email === undefined ? undefined : { slack, email };
