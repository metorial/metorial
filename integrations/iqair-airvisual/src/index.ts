import { Slate } from 'slates';
import { spec } from './spec';
import {
  getCityAirQuality,
  getCityRanking,
  getNearestAirQuality,
  getStationAirQuality,
  listLocations
} from './tools';
import { cityAqiPublished, cityPollution } from './triggers/city-pollution-trigger-group';

export let provider = Slate.create({
  spec,
  tools: [
    getCityAirQuality,
    getNearestAirQuality,
    getStationAirQuality,
    listLocations,
    getCityRanking
  ],
  triggerGroups: [cityPollution],
  triggers: [cityAqiPublished]
});
