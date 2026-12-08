require('dotenv').config();
const axios = require('axios');
const { FIELD_MAP, EDITOR_FIELDS } = require('./fieldMap');

function jiraConfig(withContentType = false) {
  const headers = { Accept: 'application/json' };
  if (withContentType) headers['Content-Type'] = 'application/json';
  return {
    auth: { username: process.env.JIRA_EMAIL, password: process.env.JIRA_API_TOKEN },
    headers,
  };
}

// Bug cards live in this Jira project (e.g. GIBR-10504). Keys from other
// projects (e.g. PRE-1045 task cards) are ignored unless the message says
// "Jira card/ticket created".
const BUG_PROJECT_KEY = (process.env.BUG_PROJECT_KEY || 'GIBR').toUpperCase();

// Plain text for "text" messages; text + link targets for rich-text "post" messages.
function extractMessageText(msg) {
  const body = JSON.parse(msg.body?.content || msg.content || '{}');

  if (msg.msg_type === 'text') return body.text || '';

  if (msg.msg_type === 'post') {
    const post = body.content ? body : Object.values(body).find((v) => v && v.content) || {};
    const parts = [post.title || ''];
    for (const row of post.content || []) {
      if (!Array.isArray(row)) continue;
      for (const el of row) {
        if (el.text) parts.push(el.text);
        if (el.href) parts.push(el.href);
      }
    }
    return parts.join(' ');
  }

  return '';
}

async function resolveJiraKey(client, chatId, threadId, options = {}) {
  const { excludeMessageId } = options;
  if (!threadId) return [];

  let pageToken;
  let allItems = [];

  do {
    const res = await client.im.message.list({
      params: {
        container_id_type: 'thread',
        container_id: threadId,
        sort_type: 'ByCreateTimeAsc',
        page_size: 50,
        page_token: pageToken,
      },
    });
    allItems = allItems.concat(res.data.items || []);
    pageToken = res.data.has_more ? res.data.page_token : null;
  } while (pageToken);

  const found = new Set();
  for (const msg of allItems) {
    if (msg.msg_type !== 'text' && msg.msg_type !== 'post') continue;
    if (excludeMessageId && msg.message_id === excludeMessageId) continue;

    try {
      const text = extractMessageText(msg);
      const isCardAnnouncement = /jira (card|ticket) created/i.test(text);

      const matches = text.match(/\b[A-Za-z]+-\d+\b/g) || [];
      for (const m of matches) {
        const key = m.toUpperCase();
        const project = key.split('-')[0];
        if (isCardAnnouncement || project === BUG_PROJECT_KEY) found.add(key);
      }
    } catch (err) {
      console.log('Skipping unparseable message:', msg.message_id);
    }
  }

  return Array.from(found);
}

function formatFieldValue(fieldDef, rawValue) {
  const val = rawValue.trim();
  switch (fieldDef.type) {
    case 'text':
      return val;
    case 'select':
    case 'priority': {
      const optionId = fieldDef.options[val.toLowerCase()];
      return optionId ? { id: optionId } : null;
    }
    default:
      return null;
  }
}

async function updateJiraFields(issueKey, parsedFields) {
  const fieldsPayload = {};
  const updatePayload = {};
  const problems = [];

  for (const [key, rawValue] of Object.entries(parsedFields)) {
    const fieldDef = FIELD_MAP[key];
    if (!fieldDef) {
      problems.push(`Unknown field: "${key}"`);
      continue;
    }

    if (fieldDef.type === 'labels') {
      const labels = rawValue.split(',').map((s) => s.trim()).filter(Boolean);
      updatePayload.labels = labels.map((l) => ({ add: l }));
      continue;
    }

    const formatted = formatFieldValue(fieldDef, rawValue);
    if (formatted === null) {
      problems.push(`Invalid value "${rawValue}" for "${key}"`);
      continue;
    }
    fieldsPayload[fieldDef.id] = formatted;
  }

  if (Object.keys(fieldsPayload).length === 0 && Object.keys(updatePayload).length === 0) {
    return { success: false, error: problems.join('\n') || 'No valid fields provided' };
  }

  const payload = {};
  if (Object.keys(fieldsPayload).length > 0) payload.fields = fieldsPayload;
  if (Object.keys(updatePayload).length > 0) payload.update = updatePayload;

  try {
    await axios.put(
      `${process.env.JIRA_BASE_URL}/rest/api/3/issue/${issueKey}`,
      payload,
      {
        auth: { username: process.env.JIRA_EMAIL, password: process.env.JIRA_API_TOKEN },
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      }
    );
    return { success: true, applied: Object.keys(parsedFields), problems };
  } catch (err) {
    return { success: false, error: err.response?.data || err.message };
  }
}

async function isAlreadyLinked(fromKey, toKey) {
  try {
    const res = await axios.get(
      `${process.env.JIRA_BASE_URL}/rest/api/3/issue/${fromKey}?fields=issuelinks`,
      {
        auth: { username: process.env.JIRA_EMAIL, password: process.env.JIRA_API_TOKEN },
        headers: { Accept: 'application/json' },
      }
    );

    const links = res.data.fields.issuelinks || [];
    return links.some(
      (link) => link.outwardIssue?.key === toKey || link.inwardIssue?.key === toKey
    );
  } catch (err) {
    console.error('Failed to check existing links:', err.response?.data || err.message);
    return false;
  }
}

async function linkJiraIssue(fromKey, toKey) {
  const alreadyLinked = await isAlreadyLinked(fromKey, toKey);
  if (alreadyLinked) {
    return { success: false, alreadyLinked: true };
  }

  try {
    await axios.post(
      `${process.env.JIRA_BASE_URL}/rest/api/3/issueLink`,
      {
        type: { name: 'Action item' },
        outwardIssue: { key: toKey },
        inwardIssue: { key: fromKey },
      },
      {
        auth: { username: process.env.JIRA_EMAIL, password: process.env.JIRA_API_TOKEN },
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      }
    );
    return { success: true };
  } catch (err) {
    return { success: false, error: err.response?.data || err.message };
  }
}

function extractCurrentFieldValue(fieldDef, raw) {
  if (raw === null || raw === undefined) return { value: '', label: '' };

  switch (fieldDef.type) {
    case 'select':
      return { value: raw.id ? String(raw.id) : '', label: raw.value || '' };
    case 'priority':
      return { value: raw.id ? String(raw.id) : '', label: raw.name || '' };
    case 'text':
      return { value: typeof raw === 'string' ? raw : String(raw), label: typeof raw === 'string' ? raw : String(raw) };
    case 'user':
      return { value: raw.accountId ? String(raw.accountId) : '', label: raw.displayName || '' };
    default:
      return { value: '', label: '' };
  }
}

function buildFieldOptions(fieldDef, editMetaFields, assignableUsers, current) {
  if (fieldDef.type === 'text') return [];

  if (fieldDef.type === 'user') {
    const seen = new Set();
    const options = [];

    // Ensure current assignee is always selectable even if outside the first page of assignable users.
    if (current.value) {
      seen.add(current.value);
      options.push({ id: current.value, label: current.label || current.value });
    }

    for (const user of assignableUsers) {
      if (!user?.accountId || seen.has(user.accountId)) continue;
      if (user.active === false || (user.accountType && user.accountType !== 'atlassian')) continue;
      seen.add(user.accountId);
      options.push({ id: user.accountId, label: user.displayName || user.accountId });
      if (options.length >= 20) break;
    }

    return options;
  }

  const metaField = editMetaFields?.[fieldDef.id];
  const allowed = Array.isArray(metaField?.allowedValues) ? metaField.allowedValues : [];
  const seen = new Set();
  let options = [];

  for (const item of allowed) {
    const id = item?.id !== undefined ? String(item.id) : '';
    const label = String(item?.value ?? item?.name ?? id).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    options.push({ id, label });
  }

  // Jira instances often have dozens of legacy/migrated priorities; keep standard P0-P5 (+ current) to stay within Lark card element limits.
  if (fieldDef.type === 'priority' && options.length > 10) {
    const standard = options.filter((o) => /^P[0-5]$/i.test(o.label) || o.id === current.value);
    if (standard.length > 0) {
      options = standard;
    }
  }

  // Fallback to static options if editmeta returned none (e.g. restricted screen metadata)
  if (options.length === 0) {
    const staticEntry = Object.values(FIELD_MAP).find((f) => f.id === fieldDef.id && f.options);
    if (staticEntry) {
      for (const [label, id] of Object.entries(staticEntry.options)) {
        if (!seen.has(String(id))) {
          seen.add(String(id));
          options.push({ id: String(id), label });
        }
      }
    }
  }

  if (current.value && !seen.has(current.value)) {
    options.unshift({ id: current.value, label: current.label || current.value });
  }

  return options;
}

async function getIssueEditorData(issueKey) {
  const fieldIds = [...EDITOR_FIELDS.map((f) => f.id), 'status'].join(',');
  const baseUrl = process.env.JIRA_BASE_URL;

  try {
    const [issueRes, editMetaRes, transitionsRes] = await Promise.all([
      axios.get(`${baseUrl}/rest/api/3/issue/${issueKey}?fields=${encodeURIComponent(fieldIds)}`, jiraConfig()),
      axios.get(`${baseUrl}/rest/api/3/issue/${issueKey}/editmeta`, jiraConfig()),
      axios.get(`${baseUrl}/rest/api/3/issue/${issueKey}/transitions`, jiraConfig()),
    ]);

    const rawFields = issueRes.data?.fields || {};
    const editMetaFields = editMetaRes.data?.fields || {};
    const transitions = transitionsRes.data?.transitions || [];

    const originalValues = {};
    const originalLabels = {};

    const currentStatusName = rawFields.status?.name || '(unknown)';
    const currentStatusValue = '__current_status__';
    originalValues.status = currentStatusValue;
    originalLabels.status = currentStatusName;

    const statusOptions = [
      { id: currentStatusValue, label: currentStatusName },
      ...transitions.map((t) => ({
        id: t.id,
        label: t.to?.name || t.name,
      })),
    ];

    const statusField = {
      id: 'status',
      label: 'Status',
      type: 'select',
      currentValue: currentStatusValue,
      currentLabel: currentStatusName,
      options: statusOptions,
      editable: transitions.length > 0,
    };

    const editorFields = [
      statusField,
      ...EDITOR_FIELDS.map((fieldDef) => {
        const current = extractCurrentFieldValue(fieldDef, rawFields[fieldDef.id]);
        originalValues[fieldDef.id] = current.value;
        originalLabels[fieldDef.id] = current.label;

        const options = buildFieldOptions(fieldDef, editMetaFields, [], current);
        const editable = fieldDef.id in editMetaFields;

        return {
          ...fieldDef,
          currentValue: current.value,
          currentLabel: current.label,
          options,
          editable,
        };
      }),
    ];

    return {
      success: true,
      issueKey,
      fields: editorFields,
      originalValues,
      originalLabels,
    };
  } catch (err) {
    return {
      success: false,
      status: err.response?.status,
      error: err.response?.data || err.message,
    };
  }
}

function formatJiraError(err) {
  const data = err.response?.data;
  if (!data) return err.message;
  const parts = [];
  if (Array.isArray(data.errorMessages) && data.errorMessages.length > 0) {
    parts.push(...data.errorMessages);
  }
  if (data.errors && typeof data.errors === 'object') {
    for (const [k, v] of Object.entries(data.errors)) {
      parts.push(`${k}: ${v}`);
    }
  }
  return parts.length > 0 ? parts.join('; ') : JSON.stringify(data);
}

async function putJiraIssueFields(issueKey, fieldsPayload) {
  return axios.put(
    `${process.env.JIRA_BASE_URL}/rest/api/3/issue/${issueKey}`,
    { fields: fieldsPayload },
    jiraConfig(true)
  );
}

async function updateJiraFieldsById(issueKey, changes) {
  const fieldIds = Object.keys(changes);
  if (fieldIds.length === 0) {
    return { success: true, succeeded: [], failed: [] };
  }

  const fieldsPayload = {};
  for (const fieldId of fieldIds) {
    fieldsPayload[fieldId] = changes[fieldId].payloadValue;
  }

  try {
    await putJiraIssueFields(issueKey, fieldsPayload);
    return { success: true, succeeded: fieldIds, failed: [] };
  } catch (err) {
    const errData = err.response?.data;
    const fieldErrors = errData?.errors && typeof errData.errors === 'object' ? errData.errors : null;

    if (fieldErrors && Object.keys(fieldErrors).length > 0) {
      const failed = [];
      const retryPayload = {};
      const retryIds = [];

      for (const fieldId of fieldIds) {
        if (fieldErrors[fieldId]) {
          failed.push({
            fieldId,
            label: changes[fieldId].label,
            reason: fieldErrors[fieldId],
          });
        } else {
          retryPayload[fieldId] = changes[fieldId].payloadValue;
          retryIds.push(fieldId);
        }
      }

      if (retryIds.length > 0) {
        try {
          await putJiraIssueFields(issueKey, retryPayload);
          return {
            success: false,
            partial: true,
            succeeded: retryIds,
            failed,
            errorMessages: errData.errorMessages || [],
          };
        } catch (retryErr) {
          return {
            success: false,
            partial: false,
            succeeded: [],
            failed,
            error: formatJiraError(retryErr),
          };
        }
      }

      return {
        success: false,
        partial: false,
        succeeded: [],
        failed,
        errorMessages: errData.errorMessages || [],
      };
    }

    return {
      success: false,
      partial: false,
      succeeded: [],
      failed: fieldIds.map((fieldId) => ({
        fieldId,
        label: changes[fieldId].label,
        reason: formatJiraError(err),
      })),
      error: formatJiraError(err),
    };
  }
}

async function transitionJiraIssue(issueKey, transitionId) {
  const baseUrl = process.env.JIRA_BASE_URL;
  try {
    await axios.post(
      `${baseUrl}/rest/api/3/issue/${issueKey}/transitions`,
      { transition: { id: transitionId } },
      jiraConfig(true)
    );
    return { success: true };
  } catch (err) {
    return {
      success: false,
      reason: formatJiraError(err),
    };
  }
}

async function addJiraComment(issueKey, commentText) {
  const paragraphs = commentText.split(/\r?\n/).map((line) => ({
    type: 'paragraph',
    content: line.length > 0 ? [{ type: 'text', text: line }] : [],
  }));

  const payload = {
    body: {
      type: 'doc',
      version: 1,
      content: paragraphs,
    },
  };

  try {
    const res = await axios.post(
      `${process.env.JIRA_BASE_URL}/rest/api/3/issue/${issueKey}/comment`,
      payload,
      jiraConfig(true)
    );
    return { success: true, commentId: res.data?.id };
  } catch (err) {
    return {
      success: false,
      status: err.response?.status,
      error: formatJiraError(err),
    };
  }
}

module.exports = {
  resolveJiraKey,
  updateJiraFields,
  linkJiraIssue,
  getIssueEditorData,
  updateJiraFieldsById,
  transitionJiraIssue,
  addJiraComment,
};