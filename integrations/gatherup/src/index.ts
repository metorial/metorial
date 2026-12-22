import { Slate } from 'slates';
import { spec } from './spec';
import {
  configureAutoFeedback,
  createBusiness,
  createCustomer,
  createCustomersBulk,
  createUser,
  deleteBusiness,
  deleteCustomer,
  getBusiness,
  getFacebookRecommendations,
  getFeedbackResponses,
  getFeedbacks,
  getGoogleQA,
  getOnlineReviews,
  getReviewWidget,
  getSurveyResults,
  listAgencyClients,
  listBusinesses,
  listBusinessTypes,
  listCustomers,
  replyToReview,
  searchBusiness,
  sendFeedbackRequest,
  updateBusiness,
  updateCustomer
} from './tools';
import {
  feedbackEvents,
  feedbackReceived,
  onlineReviewReceived,
  reviewEvents
} from './triggers/review-events';
export let provider = Slate.create({
  spec,
  tools: [
    listBusinesses,
    getBusiness,
    createBusiness,
    updateBusiness,
    deleteBusiness,
    searchBusiness,
    listCustomers,
    createCustomer,
    updateCustomer,
    deleteCustomer,
    createCustomersBulk,
    sendFeedbackRequest,
    getFeedbacks,
    getOnlineReviews,
    replyToReview,
    getSurveyResults,
    getReviewWidget,
    getGoogleQA,
    getFacebookRecommendations,
    configureAutoFeedback,
    createUser,
    listBusinessTypes,
    getFeedbackResponses,
    listAgencyClients
  ],
  triggerGroups: [feedbackEvents, reviewEvents],
  triggers: [feedbackReceived, onlineReviewReceived]
});
