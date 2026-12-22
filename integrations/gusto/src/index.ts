import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  getCompany,
  getCurrentContext,
  getPayroll,
  listContractors,
  listEmployees,
  listForms,
  listPayrolls,
  listPaySchedules,
  manageCompanyBenefit,
  manageCompanyLocation,
  manageContractor,
  manageContractorPayment,
  manageDepartment,
  manageEarningType,
  manageEmployee,
  manageEmployeeBenefit,
  manageGarnishment,
  manageJobCompensation,
  manageTimeOff,
  processPayroll
} from './tools';
import { payrollEvents, payrollProcessed } from './triggers/payroll';

export let provider = Slate.create({
  spec,
  tools: [
    getCompany,
    getCurrentContext,
    listEmployees,
    manageEmployee,
    listContractors,
    manageContractor,
    listPayrolls,
    getPayroll,
    processPayroll,
    manageContractorPayment,
    manageCompanyBenefit,
    manageEmployeeBenefit,
    listPaySchedules,
    manageEarningType,
    manageTimeOff,
    manageGarnishment,
    manageCompanyLocation,
    manageDepartment,
    listForms,
    manageJobCompensation
  ],
  triggerGroups: [payrollEvents],
  triggers: [payrollProcessed],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.gusto.com/v1/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.gusto.com/api/v2/status.json'
      }
    })
  }
});
