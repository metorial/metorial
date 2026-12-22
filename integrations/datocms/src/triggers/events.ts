// https://www.datocms.com/docs/general-concepts/webhooks#webhook-triggers
export let eventFamilies = [
  {
    entity: 'item',
    resource: 'Record',
    actions: [
      ['create', 'record_created', 'Record Created'],
      ['update', 'record_updated', 'Record Updated'],
      ['delete', 'record_deleted', 'Record Deleted'],
      ['publish', 'record_published', 'Record Published'],
      ['unpublish', 'record_unpublished', 'Record Unpublished']
    ]
  },
  {
    entity: 'upload',
    resource: 'Upload',
    actions: [
      ['create', 'upload_created', 'Upload Created'],
      ['update', 'upload_updated', 'Upload Updated'],
      ['delete', 'upload_deleted', 'Upload Deleted']
    ]
  },
  {
    entity: 'build_trigger',
    resource: 'Build Trigger',
    actions: [
      ['deploy_started', 'deploy_started', 'Deployment Started'],
      ['deploy_succeeded', 'deploy_succeeded', 'Deployment Succeeded'],
      ['deploy_failed', 'deploy_failed', 'Deployment Failed']
    ]
  },
  {
    entity: 'environment',
    resource: 'Environment',
    actions: [['promote', 'environment_promoted', 'Environment Promoted']]
  }
] as const;
