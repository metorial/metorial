import { Slate } from 'slates';
import { spec } from './spec';
import {
  getAccountInfo,
  getAdjustedMetrics,
  getBettingLines,
  getCoaches,
  getConferencesVenues,
  getCurrentSchedule,
  getDraftPicks,
  getGameMedia,
  getGameStats,
  getGames,
  getLiveScoreboard,
  getMatchupHistory,
  getPlayerSeasonOverview,
  getPlayerStats,
  getPlayoffBracket,
  getPlays,
  getRankingsRatings,
  getRecruiting,
  getSeasonCalendar,
  getTeamInfo,
  getTeamSeasonOverview,
  getTeamStats,
  getTransferPortal,
  getWinProbability,
  searchPlayers
} from './tools';
import { gameCompleted, games } from './triggers/games';

export let provider = Slate.create({
  spec,
  tools: [
    getAccountInfo,
    getSeasonCalendar,
    getCurrentSchedule,
    getGameMedia,
    getTeamSeasonOverview,
    getPlayerSeasonOverview,
    getPlayoffBracket,
    getGames,
    getGameStats,
    getTeamInfo,
    getMatchupHistory,
    searchPlayers,
    getTeamStats,
    getPlayerStats,
    getRankingsRatings,
    getRecruiting,
    getBettingLines,
    getPlays,
    getWinProbability,
    getCoaches,
    getDraftPicks,
    getConferencesVenues,
    getTransferPortal,
    getLiveScoreboard,
    getAdjustedMetrics
  ],
  triggerGroups: [games],
  triggers: [gameCompleted]
});
