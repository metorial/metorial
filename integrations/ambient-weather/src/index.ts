import { Slate } from 'slates';
import { spec } from './spec';
import { getCurrentWeather, getDeviceData, listDevices } from './tools';
import {
  stationReadings,
  weatherReadingRecorded
} from './triggers/station-readings-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [listDevices, getDeviceData, getCurrentWeather],
  triggerGroups: [stationReadings],
  triggers: [weatherReadingRecorded]
});
