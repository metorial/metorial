import { SlateConfig } from '@slates/provider';
import { z } from 'zod';

// Preserve previously stored destinations without asking for them twice at setup.
export let config = SlateConfig.create(z.looseObject({}));
