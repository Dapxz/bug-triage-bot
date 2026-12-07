const { FIELD_MAP } = require('./fieldMap');

const CLEAR_OPTION_VALUE = '__CLEAR__';
const MAX_CARD_BYTES = 27000;
const MAX_CARD_ELEMENTS = 185;

function countCardElements(card) {
  let count = 0;
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (node.tag) count += 1;
    if (Array.isArray(node.elements)) walk(node.elements);
    if (Array.isArray(node.columns)) walk(node.columns);
    if (Array.isArray(node.options)) count += node.options.length;
  }
  walk(card.body?.elements);
  return count;
}

function buildMultiFieldPickerCard(fieldKeys, jiraKey) {
  const cardId = `${jiraKey}-${Date.now()}`;

  const elements = [
    { tag: 'markdown', content: `Pick values for **${jiraKey}**:` },
  ];

  for (const fieldKey of fieldKeys) {
    const fieldDef = FIELD_MAP[fieldKey];
    if (!fieldDef || !fieldDef.options) continue;

    const optionLabels = Object.keys(fieldDef.options);
    const actionValue = { fieldKey, jiraKey, cardId, totalFields: fieldKeys };

    elements.push({ tag: 'markdown', content: `**${fieldKey}**` });
    elements.push({
      tag: 'select_static',
      placeholder: { tag: 'plain_text', content: `Choose ${fieldKey}` },
      options: optionLabels.map((label) => ({
        text: { tag: 'plain_text', content: label },
        value: label,
      })),
      value: actionValue,
      behaviors: [{ type: 'callback', value: actionValue }],
    });
  }

  const card = {
    schema: '2.0',
    config: { update_multi: true },
    header: { title: { tag: 'plain_text', content: `Set fields — ${jiraKey}` } },
    body: { elements },
  };

  return { card, cardId };
}

function buildFormFieldElements(field) {
  const labelEl = { tag: 'markdown', content: `**${field.label}**` };

  if (field.type === 'text') {
    const inputEl = {
      tag: 'input',
      name: field.id,
      placeholder: { tag: 'plain_text', content: `Enter ${field.label}` },
    };
    if (field.currentValue) {
      inputEl.default_value = field.currentValue;
    }
    return [labelEl, inputEl];
  }

  const selectOptions = field.options.map((opt) => ({
    text: { tag: 'plain_text', content: opt.label },
    value: opt.id,
  }));

  if (field.clearable) {
    selectOptions.push({
      text: {
        tag: 'plain_text',
        content: field.type === 'user' ? '— Unassigned —' : '— Clear / None —',
      },
      value: CLEAR_OPTION_VALUE,
    });
  }

  const selectEl = {
    tag: 'select_static',
    name: field.id,
    placeholder: { tag: 'plain_text', content: 'Select an option' },
    options: selectOptions,
  };

  if (field.currentValue) {
    selectEl.initial_option = field.currentValue;
  }

  return [labelEl, selectEl];
}

function buildFullEditorCard(editorData) {
  const cardId = `${editorData.issueKey}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const formElements = [];

  for (const field of editorData.fields) {
    formElements.push(...buildFormFieldElements(field));
  }

  formElements.push({
    tag: 'column_set',
    flex_mode: 'none',
    horizontal_spacing: 'small',
    columns: [
      {
        tag: 'column',
        width: 'auto',
        elements: [
          {
            tag: 'button',
            name: 'submit_btn',
            text: { tag: 'plain_text', content: 'Submit' },
            type: 'primary',
            form_action_type: 'submit',
            behaviors: [{ type: 'callback', value: { action: 'submit', cardId, jiraKey: editorData.issueKey } }],
          },
        ],
      },
      {
        tag: 'column',
        width: 'auto',
        elements: [
          {
            tag: 'button',
            name: 'cancel_btn',
            text: { tag: 'plain_text', content: 'Cancel' },
            type: 'default',
            behaviors: [{ type: 'callback', value: { action: 'cancel', cardId, jiraKey: editorData.issueKey } }],
          },
        ],
      },
    ],
  });

  const card = {
    schema: '2.0',
    config: { update_multi: true },
    header: {
      title: { tag: 'plain_text', content: `Edit Jira Fields — ${editorData.issueKey}` },
      template: 'blue',
    },
    body: {
      elements: [
        {
          tag: 'markdown',
          content: `Review and update the existing Jira issue fields for **${editorData.issueKey}**.`,
        },
        {
          tag: 'form',
          name: 'jira_editor_form',
          elements: formElements,
        },
      ],
    },
  };

  // Ensure card stays safely below Lark's 200-element and 30 KB limits by trimming non-current assignee options if needed.
  const assigneeSelect = formElements.find((el) => el.tag === 'select_static' && el.name === 'assignee');
  if (assigneeSelect) {
    while (
      (countCardElements(card) > MAX_CARD_ELEMENTS || Buffer.byteLength(JSON.stringify(card), 'utf8') > MAX_CARD_BYTES) &&
      assigneeSelect.options.length > 3
    ) {
      const idxToRemove = assigneeSelect.options.findIndex(
        (opt) => opt.value !== assigneeSelect.initial_option && opt.value !== CLEAR_OPTION_VALUE
      );
      if (idxToRemove === -1) break;
      assigneeSelect.options.splice(idxToRemove, 1);
    }
  }

  return { card, cardId };
}

function buildStatusCard(title, markdownBody, template = 'green') {
  return {
    schema: '2.0',
    config: { update_multi: true },
    header: {
      title: { tag: 'plain_text', content: title },
      template,
    },
    body: {
      elements: [{ tag: 'markdown', content: markdownBody }],
    },
  };
}

module.exports = {
  CLEAR_OPTION_VALUE,
  buildMultiFieldPickerCard,
  buildFullEditorCard,
  buildStatusCard,
};