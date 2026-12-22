import { SlateTrigger } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { companySaved, jobFinished, personEmailFound, personSaved } from './event-schemas';
import { workspaceEvents } from './events-trigger-group';

const common = {
  eventId: z.string(),
  occurredAt: z.iso.datetime({ offset: true })
};
const personFields = {
  ...common,
  personId: z.string(),
  person: personSaved.shape.data.shape.person
};
const listFields = {
  listIds: z.array(z.string()),
  savedAt: common.occurredAt
};

export const savedPerson = SlateTrigger.create(spec, {
  key: 'person_saved',
  name: 'Person Saved',
  description: 'Fires when a person is added to saved people in the workspace.'
})
  .triggerGroup(workspaceEvents)
  .input(personSaved)
  .output(z.object({ ...personFields, ...listFields }))
  .eventAttributes(['personId', 'listIds'])
  .matches(value => personSaved.safeParse(value).success)
  .map(async ({ input }) => ({
    type: input.type,
    id: input.id,
    output: {
      eventId: input.id,
      occurredAt: input.created_at,
      personId: input.data.person.id,
      person: input.data.person,
      listIds: input.data.list_ids,
      savedAt: input.data.saved_at
    }
  }))
  .build();

export const foundEmail = SlateTrigger.create(spec, {
  key: 'person_email_found',
  name: 'Person Email Found',
  description:
    'Fires when a valid email becomes available for a saved person in the workspace.'
})
  .triggerGroup(workspaceEvents)
  .input(personEmailFound)
  .output(z.object(personFields))
  .eventAttributes(['personId'])
  .matches(value => personEmailFound.safeParse(value).success)
  .map(async ({ input }) => ({
    type: input.type,
    id: input.id,
    output: {
      eventId: input.id,
      occurredAt: input.created_at,
      personId: input.data.person.id,
      person: input.data.person
    }
  }))
  .build();

export const savedCompany = SlateTrigger.create(spec, {
  key: 'company_saved',
  name: 'Company Saved',
  description: 'Fires when a company enters the workspace’s saved companies.'
})
  .triggerGroup(workspaceEvents)
  .input(companySaved)
  .output(
    z.object({
      ...common,
      ...listFields,
      companyId: z.string(),
      company: companySaved.shape.data.shape.company
    })
  )
  .eventAttributes(['companyId', 'listIds'])
  .matches(value => companySaved.safeParse(value).success)
  .map(async ({ input }) => ({
    type: input.type,
    id: input.id,
    output: {
      eventId: input.id,
      occurredAt: input.created_at,
      companyId: input.data.company.id,
      company: input.data.company,
      listIds: input.data.list_ids,
      savedAt: input.data.saved_at
    }
  }))
  .build();

export const finishedJob = SlateTrigger.create(spec, {
  key: 'job_finished',
  name: 'Bulk Job Finished',
  description:
    'Fires when an enrichment or email verification job completes, fails, or is cancelled.'
})
  .triggerGroup(workspaceEvents)
  .input(jobFinished)
  .output(
    z.object({
      ...common,
      jobId: z.string(),
      jobType: z.string(),
      status: jobFinished.shape.data.shape.job.shape.status,
      job: jobFinished.shape.data.shape.job,
      links: jobFinished.shape.data.shape.links
    })
  )
  .eventAttributes(['jobId', 'jobType', 'status'])
  .matches(value => jobFinished.safeParse(value).success)
  .map(async ({ input }) => ({
    type: input.type,
    id: input.id,
    output: {
      eventId: input.id,
      occurredAt: input.created_at,
      jobId: input.data.job.id,
      jobType: input.data.job.type,
      status: input.data.job.status,
      job: input.data.job,
      links: input.data.links
    }
  }))
  .build();
