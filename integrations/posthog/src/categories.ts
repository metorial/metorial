import { toolCategory } from 'slates';
import {
  createActionTool,
  createAnnotationTool,
  createCohortTool,
  createDashboardTool,
  createExperimentTool,
  createFeatureFlagTool,
  createSurveyTool,
  deleteActionTool,
  deleteAnnotationTool,
  deleteCohortTool,
  deleteDashboardTool,
  deleteExperimentTool,
  deleteFeatureFlagTool,
  deleteSurveyTool,
  evaluateFeatureFlagsTool,
  getActionTool,
  getAnnotationTool,
  getCohortTool,
  getDashboardTool,
  getExperimentTool,
  getFeatureFlagTool,
  getInsightTool,
  getSessionRecordingTool,
  getSurveyTool,
  listActionsTool,
  listAnnotationsTool,
  listCohortsTool,
  listDashboardsTool,
  listEventDefinitionsTool,
  listExperimentsTool,
  listFeatureFlagsTool,
  listInsightsTool,
  listPropertyDefinitionsTool,
  listSessionRecordingsTool,
  listSurveysTool,
  runQueryTool,
  updateActionTool,
  updateAnnotationTool,
  updateCohortTool,
  updateDashboardTool,
  updateExperimentTool,
  updateFeatureFlagTool,
  updateSurveyTool
} from './tools';

export let toolCategories = [
  toolCategory({
    key: 'product_analytics',
    name: 'Product Analytics',
    description:
      'Dashboards, insights, HogQL queries, actions, cohorts, annotations, and event and property definitions.',
    tools: [
      listDashboardsTool,
      getDashboardTool,
      createDashboardTool,
      updateDashboardTool,
      deleteDashboardTool,
      listInsightsTool,
      getInsightTool,
      runQueryTool,
      listActionsTool,
      getActionTool,
      createActionTool,
      updateActionTool,
      deleteActionTool,
      listCohortsTool,
      getCohortTool,
      createCohortTool,
      updateCohortTool,
      deleteCohortTool,
      listAnnotationsTool,
      getAnnotationTool,
      createAnnotationTool,
      updateAnnotationTool,
      deleteAnnotationTool,
      listEventDefinitionsTool,
      listPropertyDefinitionsTool
    ]
  }),
  toolCategory({
    key: 'feature_flags',
    name: 'Feature Flags',
    description: 'Feature flag definitions, rollout settings, and flag evaluation for users.',
    tools: [
      listFeatureFlagsTool,
      getFeatureFlagTool,
      createFeatureFlagTool,
      updateFeatureFlagTool,
      deleteFeatureFlagTool,
      evaluateFeatureFlagsTool
    ]
  }),
  toolCategory({
    key: 'experiments',
    name: 'Experiments',
    description: 'A/B test experiments, their configuration, metrics, and results.',
    tools: [
      listExperimentsTool,
      getExperimentTool,
      createExperimentTool,
      updateExperimentTool,
      deleteExperimentTool
    ]
  }),
  toolCategory({
    key: 'surveys',
    name: 'Surveys',
    description: 'Surveys, their questions, configuration, and status.',
    tools: [
      listSurveysTool,
      getSurveyTool,
      createSurveyTool,
      updateSurveyTool,
      deleteSurveyTool
    ]
  }),
  toolCategory({
    key: 'session_replay',
    name: 'Session Replay',
    description: 'Session recording metadata, filterable by person and date range.',
    tools: [listSessionRecordingsTool, getSessionRecordingTool]
  })
];
