import { Slate } from 'slates';
import { spec } from './spec';
import {
  getEventMarketsTool,
  getEventOddsTool,
  getEventsTool,
  getHistoricalEventMarketsTool,
  getHistoricalEventOddsTool,
  getHistoricalEventsTool,
  getHistoricalOddsTool,
  getOddsTool,
  getParticipantsTool,
  getScoresTool,
  listSportsTool
} from './tools';
import { gameCompleted, gameResults } from './triggers/game-results-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [
    listSportsTool,
    getOddsTool,
    getScoresTool,
    getEventsTool,
    getEventOddsTool,
    getEventMarketsTool,
    getParticipantsTool,
    getHistoricalOddsTool,
    getHistoricalEventsTool,
    getHistoricalEventOddsTool,
    getHistoricalEventMarketsTool
  ],
  triggerGroups: [gameResults],
  triggers: [gameCompleted]
});
