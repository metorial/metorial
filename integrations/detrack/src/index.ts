import { Slate } from 'slates';
import { spec } from './spec';
import {
  createJobTool,
  deleteJobTool,
  downloadPodTool,
  getJobTool,
  getVehicleTool,
  listDepotsTool,
  listJobsTool,
  listRoutesTool,
  listVehiclesTool,
  manageVehicleTool,
  reattemptJobTool,
  searchJobsTool,
  updateJobTool
} from './tools';
import { jobStatus, jobStatusUpdated } from './triggers/job-status';
export let provider = Slate.create({
  spec,
  tools: [
    createJobTool,
    updateJobTool,
    getJobTool,
    listJobsTool,
    searchJobsTool,
    deleteJobTool,
    reattemptJobTool,
    downloadPodTool,
    listVehiclesTool,
    manageVehicleTool,
    getVehicleTool,
    listDepotsTool,
    listRoutesTool
  ],
  triggerGroups: [jobStatus],
  triggers: [jobStatusUpdated]
});
