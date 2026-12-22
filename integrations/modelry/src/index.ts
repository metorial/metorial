import { Slate } from 'slates';
import { spec } from './spec';
import {
  createProduct,
  deleteProduct,
  getModelingRequest,
  getProduct,
  listModelingRequests,
  listProducts,
  listWorkspaces,
  updateProduct
} from './tools';
import {
  modelingRequestCreated,
  modelingRequestEvents,
  modelingRequestStatusChanged
} from './triggers/modeling-requests';
import { productCreated, productEvents } from './triggers/products';

export let provider = Slate.create({
  spec,
  tools: [
    createProduct,
    getProduct,
    deleteProduct,
    listProducts,
    listWorkspaces,
    updateProduct,
    listModelingRequests,
    getModelingRequest
  ],
  triggerGroups: [modelingRequestEvents, productEvents],
  triggers: [modelingRequestCreated, modelingRequestStatusChanged, productCreated]
});
