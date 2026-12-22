import { Slate } from 'slates';
import { spec } from './spec';
import { listInterviewResponses, listJobs } from './tools';
import {
  interviewEvents,
  interviewResponseReceived
} from './triggers/interview-events-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [listJobs, listInterviewResponses],
  triggerGroups: [interviewEvents],
  triggers: [interviewResponseReceived]
});
