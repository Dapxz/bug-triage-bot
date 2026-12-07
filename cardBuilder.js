const { FIELD_MAP } = require('./fieldMap');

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

module.exports = { buildMultiFieldPickerCard };