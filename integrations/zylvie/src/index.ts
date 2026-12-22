import { Slate } from 'slates';
import { spec } from './spec';
import {
  createCoupon,
  createProduct,
  deleteCoupon,
  deleteProduct,
  getAccount,
  getCouponEligibility,
  grantCouponEligibility,
  listCoupons,
  redeemLicenseKey,
  refundLicenseKey,
  updateCoupon,
  updateProduct,
  verifyLicenseKey,
  verifySubscription
} from './tools';
import { newLead, newSale, storeEvents } from './triggers/sales';
export let provider = Slate.create({
  spec,
  tools: [
    createProduct,
    updateProduct,
    deleteProduct,
    createCoupon,
    updateCoupon,
    deleteCoupon,
    listCoupons,
    verifyLicenseKey,
    redeemLicenseKey,
    refundLicenseKey,
    verifySubscription,
    getAccount,
    getCouponEligibility,
    grantCouponEligibility
  ],
  triggerGroups: [storeEvents],
  triggers: [newSale!, newLead!]
});
