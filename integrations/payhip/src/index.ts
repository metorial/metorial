import { Slate } from 'slates';
import { spec } from './spec';
import {
  createCoupon,
  getCoupon,
  listCoupons,
  manageLicense,
  updateLicenseUsage,
  verifyLicense
} from './tools';
import { storeEvents, storeTriggers } from './triggers/events';

export let provider = Slate.create({
  spec,
  tools: [
    createCoupon,
    listCoupons,
    getCoupon,
    verifyLicense,
    manageLicense,
    updateLicenseUsage
  ],
  triggerGroups: [storeEvents],
  triggers: storeTriggers
});
