require('dotenv').config();
const axios = require('axios');
const { FIELD_MAP } = require('./fieldMap');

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

module.exports = { resolveJiraKey, updateJiraFields, linkJiraIssue };