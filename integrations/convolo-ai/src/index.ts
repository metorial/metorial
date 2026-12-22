import { Slate } from 'slates';
import { spec } from './spec';
import {
  getDialerAgents,
  getDialerCallReports,
  getDialerCallsCount,
  getDialerStatistics,
  getSpeedToLeadReports,
  triggerCall
} from './tools';
import {
  dialerCallReported,
  dialerCalls,
  speedToLeadCallCompleted,
  speedToLeadCalls,
  speedToLeadLeadCreated
} from './triggers/calls';
export let provider = Slate.create({
  spec,
  tools: [
    triggerCall,
    getSpeedToLeadReports,
    getDialerCallReports,
    getDialerStatistics,
    getDialerAgents,
    getDialerCallsCount
  ],
  triggerGroups: [speedToLeadCalls, dialerCalls],
  triggers: [speedToLeadCallCompleted, speedToLeadLeadCreated, dialerCallReported]
});
