import { SlateSpecification } from 'slates';
import { auth } from './auth';
import { config } from './config';
import { FINGERTIP_SUNSET_DATE, FINGERTIP_SUNSET_URL } from './lib/retirement';

export let spec = SlateSpecification.create({
  key: 'fingertip',
  name: 'Fingertip',
  description:
    'Retired: Fingertip closed on May 1, 2026 and its API is no longer available. Existing tools are retained for compatibility and report that the service is unavailable.',
  metadata: {
    deprecated: true,
    sunsetDate: FINGERTIP_SUNSET_DATE,
    sunsetAnnouncementUrl: FINGERTIP_SUNSET_URL
  },
  config,
  auth
});
