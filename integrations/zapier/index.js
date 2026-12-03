// LeadOrbit Zapier app. Deploy with:  npm i -g zapier-platform-cli && zapier login && zapier register "LeadOrbit" && zapier push
const { version } = require('./package.json');
const { version: platformVersion } = require('zapier-platform-core');

const base = (bundle) => String(bundle.authData.baseUrl).replace(/\/$/, '') + '/api';

const authentication = {
  type: 'custom',
  fields: [
    { key: 'baseUrl', label: 'LeadOrbit URL', required: true, helpText: 'e.g. https://crm.yourcompany.com' },
    { key: 'apiKey', label: 'API Key', required: true, type: 'password', helpText: 'LeadOrbit → Integrations → REST API' },
  ],
  test: { url: '{{bundle.authData.baseUrl}}/api/v1/me' },
  connectionLabel: '{{json.workspace}}',
};

const addApiKey = (request, z, bundle) => {
  if (bundle.authData.apiKey) request.headers['x-api-key'] = bundle.authData.apiKey;
  return request;
};

// ---------- Instant (REST hook) triggers ----------
const hookTrigger = (key, event, noun, label, description) => ({
  key, noun,
  display: { label, description },
  operation: {
    type: 'hook',
    performSubscribe: async (z, bundle) => (await z.request({ url: `${base(bundle)}/v1/hooks`, method: 'POST', body: { url: bundle.targetUrl, event, source: 'zapier' } })).data,
    performUnsubscribe: async (z, bundle) => (await z.request({ url: `${base(bundle)}/v1/hooks/${bundle.subscribeData.id}`, method: 'DELETE' })).data,
    perform: (z, bundle) => [{ ...bundle.cleanedRequest.data, id: bundle.cleanedRequest.id || bundle.cleanedRequest.data?.id }],
    performList: async (z, bundle) => {
      if (event === 'lead.created') return (await z.request({ url: `${base(bundle)}/v1/leads`, params: { limit: 3 } })).data;
      return (await z.request({ url: `${base(bundle)}/v1/samples/${event}` })).data.map((d, i) => ({ id: `sample_${i}`, ...d }));
    },
    sample: { id: 'cl_sample', firstName: 'Asha', lastName: 'Verma', email: 'asha@example.com', phone: '+919800000000', stage: 'New', source: 'Website', score: 40 },
  },
});

// ---------- Actions ----------
const leadFields = [
  { key: 'firstName', label: 'First name', required: true }, { key: 'lastName', label: 'Last name' },
  { key: 'email', label: 'Email' }, { key: 'phone', label: 'Phone' }, { key: 'company', label: 'Company' },
  { key: 'jobTitle', label: 'Job title' }, { key: 'city', label: 'City' }, { key: 'country', label: 'Country' },
  { key: 'source', label: 'Source', default: 'Zapier' }, { key: 'campaign', label: 'Campaign' },
  { key: 'value', label: 'Deal value', type: 'number' }, { key: 'tags', label: 'Tags (comma separated)' },
  { key: 'stage', label: 'Stage', dynamic: 'stageList.name.name' }, { key: 'ownerEmail', label: 'Owner email', dynamic: 'userList.email.name' },
  { key: 'note', label: 'Note', type: 'text' },
  async (z, bundle) => (await z.request({ url: `${base(bundle)}/v1/custom-fields` })).data.map((f) => ({ key: `custom.${f.key}`, label: f.label, type: f.type === 'number' ? 'number' : 'string' })),
];

const createLead = {
  key: 'create_lead', noun: 'Lead',
  display: { label: 'Create or Update Lead', description: 'Creates a lead, or updates the existing lead with the same email/phone.' },
  operation: {
    inputFields: leadFields,
    perform: async (z, bundle) => (await z.request({ url: `${base(bundle)}/v1/leads`, method: 'POST', body: bundle.inputData })).data,
    sample: { id: 'cl_sample', fullName: 'Asha Verma', _action: 'created' },
  },
};

const addActivity = {
  key: 'add_activity', noun: 'Activity',
  display: { label: 'Add Activity to Lead', description: 'Logs a note, call, email, meeting, WhatsApp or SMS on a lead timeline.' },
  operation: {
    inputFields: [
      { key: 'leadId', label: 'Lead', required: true, dynamic: 'newLead.id.fullName', search: 'findLead.id' },
      { key: 'type', label: 'Type', choices: ['NOTE', 'CALL', 'EMAIL', 'MEETING', 'WHATSAPP', 'SMS'], default: 'NOTE' },
      { key: 'subject', label: 'Subject' }, { key: 'body', label: 'Details', type: 'text' },
    ],
    perform: async (z, bundle) => (await z.request({ url: `${base(bundle)}/v1/leads/${bundle.inputData.leadId}/activities`, method: 'POST', body: { type: bundle.inputData.type, subject: bundle.inputData.subject, body: bundle.inputData.body } })).data,
    sample: { id: 'act_sample', type: 'NOTE' },
  },
};

const updateStage = {
  key: 'update_lead', noun: 'Lead',
  display: { label: 'Update Lead', description: 'Updates stage, owner or any field of an existing lead.' },
  operation: {
    inputFields: [{ key: 'leadId', label: 'Lead', required: true, search: 'findLead.id', dynamic: 'newLead.id.fullName' }, ...leadFields.filter((f) => typeof f === 'function' || f.key !== 'firstName'), { key: 'firstName', label: 'First name' }],
    perform: async (z, bundle) => { const { leadId, ...body } = bundle.inputData; return (await z.request({ url: `${base(bundle)}/v1/leads/${leadId}`, method: 'PATCH', body })).data; },
    sample: { id: 'cl_sample', stage: 'Qualified' },
  },
};

const createTask = {
  key: 'create_task', noun: 'Task',
  display: { label: 'Create Task', description: 'Schedules a follow-up task, optionally linked to a lead.' },
  operation: {
    inputFields: [
      { key: 'title', label: 'Title', required: true }, { key: 'leadId', label: 'Lead', search: 'findLead.id', dynamic: 'newLead.id.fullName' },
      { key: 'assigneeEmail', label: 'Assignee email', dynamic: 'userList.email.name' }, { key: 'dueAt', label: 'Due', type: 'datetime' },
      { key: 'type', label: 'Type', choices: ['CALL', 'EMAIL', 'MEETING', 'FOLLOW_UP'], default: 'FOLLOW_UP' },
      { key: 'priority', label: 'Priority', choices: ['LOW', 'MEDIUM', 'HIGH'], default: 'MEDIUM' }, { key: 'description', label: 'Notes', type: 'text' },
    ],
    perform: async (z, bundle) => (await z.request({ url: `${base(bundle)}/v1/tasks`, method: 'POST', body: bundle.inputData })).data,
    sample: { id: 'task_sample', title: 'Call back' },
  },
};

const findLead = {
  key: 'findLead', noun: 'Lead',
  display: { label: 'Find Lead', description: 'Finds a lead by email or phone.' },
  operation: {
    inputFields: [{ key: 'email', label: 'Email' }, { key: 'phone', label: 'Phone' }],
    perform: async (z, bundle) => (await z.request({ url: `${base(bundle)}/v1/leads/search`, params: { email: bundle.inputData.email || '', phone: bundle.inputData.phone || '' } })).data,
    sample: { id: 'cl_sample', fullName: 'Asha Verma' },
  },
};

// Hidden helper triggers for dropdowns
const listTrigger = (key, noun, path) => ({ key, noun, display: { label: `List ${noun}s`, description: `Dropdown helper`, hidden: true }, operation: { perform: async (z, bundle) => (await z.request({ url: `${base(bundle)}${path}` })).data.map((x) => ({ ...x, id: x.id ?? x.email })) } });

const triggers = [
  hookTrigger('newLead', 'lead.created', 'Lead', 'New Lead', 'Triggers when a new lead is created (form, API, import, WhatsApp, manual).'),
  hookTrigger('stageChanged', 'lead.stage_changed', 'Lead', 'Lead Stage Changed', 'Triggers when a lead moves to another pipeline stage.'),
  hookTrigger('leadAssigned', 'lead.assigned', 'Lead', 'Lead Assigned', 'Triggers when a lead is assigned to a rep.'),
  hookTrigger('newActivity', 'activity.created', 'Activity', 'New Activity', 'Triggers on calls, emails, meetings, notes and messages.'),
  hookTrigger('whatsappReceived', 'whatsapp.received', 'Message', 'WhatsApp Message Received', 'Triggers when a lead sends a WhatsApp message.'),
  hookTrigger('taskCompleted', 'task.completed', 'Task', 'Task Completed', 'Triggers when a task is marked done.'),
  hookTrigger('formSubmitted', 'form.submitted', 'Submission', 'Form Submitted', 'Triggers on every web form submission.'),
  listTrigger('stageList', 'Stage', '/v1/stages'),
  listTrigger('userList', 'User', '/v1/users'),
];

module.exports = {
  version, platformVersion, authentication,
  beforeRequest: [addApiKey],
  triggers: Object.fromEntries(triggers.map((t) => [t.key, t])),
  creates: Object.fromEntries([createLead, updateStage, addActivity, createTask].map((c) => [c.key, c])),
  searches: { [findLead.key]: findLead },
};
