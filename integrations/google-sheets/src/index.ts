import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  batchUpdate,
  clearCells,
  createChart,
  createFilterView,
  createPivotTable,
  createSpreadsheet,
  deleteSpreadsheet,
  formatCells,
  getSpreadsheet,
  manageNamedRanges,
  manageProtectedRanges,
  manageSheets,
  mergeCells,
  readCells,
  setDataValidation,
  updateSpreadsheet,
  writeCells
} from './tools';
// import { newRow, newRows } from './triggers';

export let provider = Slate.create({
  spec,
  tools: [
    createSpreadsheet,
    getSpreadsheet,
    updateSpreadsheet,
    deleteSpreadsheet,
    readCells,
    writeCells,
    clearCells,
    manageSheets,
    formatCells,
    batchUpdate,
    createChart,
    createPivotTable,
    setDataValidation,
    manageProtectedRanges,
    manageNamedRanges,
    createFilterView,
    mergeCells
  ],
  // Parked: spreadsheet activity is now observed through Google Drive file events.
  // The code under ./triggers is kept so the triggers can be registered again.
  // triggerGroups: [newRows],
  // triggers: [newRow]
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://sheets.googleapis.com/v4/spreadsheets/test',
          expectStatus: [403]
        }
      ],
      status: {
        format: 'google',
        url: 'https://www.google.com/appsstatus/dashboard/incidents.json',
        products: ['Google Sheets']
      }
    })
  }
});
