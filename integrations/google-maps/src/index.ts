import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  autocompleteTool,
  computeRouteMatrixTool,
  generateStaticMapTool,
  geocodeTool,
  geolocateTool,
  getAirQualityTool,
  getDirectionsTool,
  getElevationTool,
  getPlaceDetailsTool,
  getPlacePhotoTool,
  getTimezoneTool,
  searchPlacesTool,
  snapToRoadsTool,
  validateAddressTool
} from './tools';

export let provider = Slate.create({
  spec,
  tools: [
    geocodeTool,
    validateAddressTool,
    searchPlacesTool,
    autocompleteTool,
    getPlaceDetailsTool,
    getPlacePhotoTool,
    getDirectionsTool,
    computeRouteMatrixTool,
    getElevationTool,
    getTimezoneTool,
    getAirQualityTool,
    snapToRoadsTool,
    generateStaticMapTool,
    geolocateTool
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://maps.googleapis.com/maps/api/geocode/json?address=x',
          expectStatus: [200],
          bodyIncludes: 'REQUEST_DENIED'
        }
      ]
    })
  }
});
