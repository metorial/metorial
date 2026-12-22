import { Slate } from 'slates';
import { spec } from './spec';
import {
  addTravelBoundary,
  createLocation,
  deleteLocation,
  findLocations,
  getLocation,
  getMap,
  listMaps,
  lookupTerritory,
  searchNearby,
  updateLocation
} from './tools';
import { mapCreated, maps } from './triggers/maps';

export let provider = Slate.create({
  spec,
  tools: [
    listMaps,
    getMap,
    getLocation,
    createLocation,
    updateLocation,
    deleteLocation,
    findLocations,
    searchNearby,
    addTravelBoundary,
    lookupTerritory
  ],
  triggerGroups: [maps],
  triggers: [mapCreated]
});
