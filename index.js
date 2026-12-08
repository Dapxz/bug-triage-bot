require('dotenv').config();
const Lark = require('@larksuiteoapi/node-sdk');
const { parseSetCommand, parseCommentCommand } = require('./commandParser');
const {
  resolveJiraKey,
  updateJiraFields,
  linkJiraIssue,
  getIssueEditorData,
  updateJiraFieldsById,
  transitionJiraIssue,
  addJiraComment,
} = require('./jira');
const { FIELD_MAP } = require('./fieldMap');
const {
  CLEAR_OPTION_VALUE,
  buildMultiFieldPickerCard,
  buildFullEditorCard,
  buildStatusCard,
} = require('./cardBuilder');

const cardSessions = new Map(); // cardId -> session state

const baseConfig = {
  appId: process.env.LARK_APP_ID,
  appSecret: process.env.LARK_APP_SECRET,
  domain: Lark.Domain.Lark,
};

const client = new Lark.Client(baseConfig);
const wsClient = new Lark.WSClient({ ...baseConfig, loggerLevel: Lark.LoggerLevel.debug });

const USAGE = [
  '❌ No fields provided.',
  '',
  'Text fields (applied immediately):',
  'set',
  'device : iPhone 16',
  'reporter email : name@go-jek.com',
  'labels : ios, shakebugs',
  '',
  'Dropdown fields (just the name, no value):',
  'set',
  'platform type',
  'bug category',
  'bug source',
  'priority',
  'product name',
  'stream',
].join('\n');

wsClient.start({
  eventDispatcher: new Lark.EventDispatcher({}).register({
    'im.message.receive_v1': async (data) => {
      try {
        const { message } = data;
        const parsed = JSON.parse(message.content);

        const mentions = message.mentions || [];
        const mentionedBot = mentions.some((m) => m.id?.open_id === process.env.LARK_BOT_OPEN_ID);
        if (!mentionedBot) return;

        if (!message.thread_id) {
          console.log('Not inside a thread, ignoring...');
          return;
        }

        const commandText = parsed.text.replace(/@_user_\d+/g, '').trim();
        console.log('Command:', commandText);

        if (!commandText) {
          await reply(message.message_id, 'What can I help you? 🤖');
          return;
        }

        const lower = commandText.toLowerCase();
        const isComment = /^(?:set\s+)?comment(\s|$)/.test(lower);
        const isSet = !isComment && /^set(\s|$)/.test(lower);
        const isLink = /^link(\s|$)/.test(lower);

        // "find jira link" style search -- never triggered by set/link/comment commands
        const isJiraSearchIntent =
          !isComment &&
          !isSet &&
          !isLink &&
          lower.includes('jira') &&
          (lower.includes('link') || lower.includes('find') || lower.includes('search'));

        if (isJiraSearchIntent) {
          const jiraKeys = await resolveJiraKey(client, message.chat_id, message.thread_id, {
            excludeMessageId: message.message_id,
          });

          let replyText;
          if (jiraKeys.length === 0) {
            replyText = `❌ No Jira link found in this thread.`;
          } else if (jiraKeys.length === 1) {
            replyText = `🔍 Found it: ${process.env.JIRA_BASE_URL}/browse/${jiraKeys[0]}`;
          } else {
            replyText = `🔍 Found ${jiraKeys.length} Jira links:\n` +
              jiraKeys.map((k) => `${process.env.JIRA_BASE_URL}/browse/${k}`).join('\n');
          }
          await reply(message.message_id, replyText);
          return;
        }

        if (isLink) {
          const match = commandText.match(/\b[A-Za-z]+-\d+\b/);
          if (!match) {
            await reply(message.message_id, '❌ No valid issue key found. Example: link PRE-1022');
            return;
          }
          const toKey = match[0].toUpperCase();

          const jiraKeys = await resolveJiraKey(client, message.chat_id, message.thread_id, {
            excludeMessageId: message.message_id,
          });
          if (jiraKeys.length === 0) {
            await reply(message.message_id, '❌ No Jira issue found in this thread.');
            return;
          }
          if (jiraKeys.length > 1) {
            await reply(message.message_id, '⚠️ Multiple Jira links found in this thread, cannot link automatically.');
            return;
          }

          const fromKey = jiraKeys[0];
          const result = await linkJiraIssue(fromKey, toKey);

          let msg;
          if (result.alreadyLinked) {
            msg = `ℹ️ ${fromKey} is already linked to ${toKey}.`;
          } else if (result.success) {
            msg = `✅ Linked ${fromKey} → has action item → ${toKey}`;
          } else {
            msg = `❌ Failed to link: ${JSON.stringify(result.error)}`;
          }

          await reply(message.message_id, msg);
          return;
        }

        if (isComment) {
          const { explicitIssueKey, commentText } = parseCommentCommand(commandText);
          if (!commentText) {
            await reply(
              message.message_id,
              '❌ Please provide a comment.\nExample: `@Bug Triage Bot comment This issue is marked as invalid...`'
            );
            return;
          }

          const jiraKeys = explicitIssueKey
            ? [explicitIssueKey]
            : await resolveJiraKey(client, message.chat_id, message.thread_id, {
                excludeMessageId: message.message_id,
              });

          if (jiraKeys.length === 0) {
            await reply(
              message.message_id,
              '❌ Could not identify a Jira issue key in this thread. Please provide one (e.g. `@Bug Triage Bot comment GIBR-10504 ...`).'
            );
            return;
          }
          if (jiraKeys.length > 1) {
            await reply(
              message.message_id,
              `⚠️ Found multiple Jira links in this thread, please specify one (e.g. \`comment ${jiraKeys[0]} ...\`):\n` +
                jiraKeys.map((k) => `${process.env.JIRA_BASE_URL}/browse/${k}`).join('\n')
            );
            return;
          }

          const jiraKey = jiraKeys[0];
          const result = await addJiraComment(jiraKey, commentText);
          if (result.success) {
            await reply(
              message.message_id,
              `✅ Comment added to **${jiraKey}**\n${process.env.JIRA_BASE_URL}/browse/${jiraKey}`
            );
          } else {
            await reply(
              message.message_id,
              `❌ Failed to add comment to **${jiraKey}**: ${result.error}`
            );
          }
          return;
        }

        if (isSet) {
          const { explicitIssueKey, fields, fieldsNeedingPicker } = parseSetCommand(commandText);

          const pickerFields = fieldsNeedingPicker.filter((k) => {
            const def = FIELD_MAP[k];
            return def && (def.type === 'select' || def.type === 'priority');
          });

          const jiraKeys = explicitIssueKey
            ? [explicitIssueKey]
            : await resolveJiraKey(client, message.chat_id, message.thread_id, {
                excludeMessageId: message.message_id,
              });

          if (jiraKeys.length === 0) {
            await reply(
              message.message_id,
              '❌ Could not identify a Jira issue key in this thread. Please provide the issue key (e.g. `@Bug Triage Bot set GIBR-10504`) or post the Jira link in this thread.'
            );
            return;
          }
          if (jiraKeys.length > 1) {
            await reply(
              message.message_id,
              `⚠️ Found multiple Jira links in this thread, please specify one (e.g. \`set ${jiraKeys[0]}\`):\n` +
                jiraKeys.map((k) => `${process.env.JIRA_BASE_URL}/browse/${k}`).join('\n')
            );
            return;
          }

          const jiraKey = jiraKeys[0];

          // Bare `set` or `set <KEY>` -> full pre-populated 12-field editor form
          if (Object.keys(fields).length === 0 && pickerFields.length === 0) {
            const editorData = await getIssueEditorData(jiraKey);
            if (!editorData.success) {
              const errMsg =
                editorData.status === 404
                  ? `❌ Jira issue **${jiraKey}** was not found.`
                  : `❌ Failed to load Jira issue **${jiraKey}**: ${JSON.stringify(editorData.error)}`;
              await reply(message.message_id, errMsg);
              return;
            }

            const { card, cardId } = buildFullEditorCard(editorData);
            cardSessions.set(cardId, {
              type: 'full_editor',
              status: 'open',
              jiraKey,
              messageId: message.message_id,
              initiatorOpenId: message.sender?.sender_id?.open_id || null,
              fields: editorData.fields,
              originalValues: editorData.originalValues,
              originalLabels: editorData.originalLabels,
            });

            await client.im.message.reply({
              path: { message_id: message.message_id },
              data: { msg_type: 'interactive', content: JSON.stringify(card) },
            });
            return;
          }

          // Legacy inline `set` with `key : value` lines
          if (Object.keys(fields).length > 0) {
            const result = await updateJiraFields(jiraKey, fields);
            const replyText = result.success
              ? `✅ Updated ${jiraKey}\n\nSet: ${result.applied.join(', ')}` +
                (result.problems.length ? `\n\n⚠️ Skipped:\n${result.problems.join('\n')}` : '')
              : `❌ Failed to update ${jiraKey}\n\n${JSON.stringify(result.error, null, 2)}`;
            await reply(message.message_id, replyText);
          }

          // Legacy `set` with specific dropdown field names
          if (pickerFields.length > 0) {
            const { card, cardId } = buildMultiFieldPickerCard(pickerFields, jiraKey);
            cardSessions.set(cardId, { jiraKey, totalFields: pickerFields, filled: {} });

            await client.im.message.reply({
              path: { message_id: message.message_id },
              data: { msg_type: 'interactive', content: JSON.stringify(card) },
            });
          }
          return;
        }

        await reply(message.message_id, `Unknown command:\n${commandText}`);
      } catch (err) {
        console.error(err);
      }
    },

    // Fires when someone interacts with a card button or dropdown
    'card.action.trigger': async (data) => {
      try {
        const actionValue = data.action?.value || {};

        if (actionValue.action === 'submit' || actionValue.action === 'cancel') {
          return await handleFullEditorAction(data, actionValue);
        }

        // Legacy multi-field dropdown card handler
        const { fieldKey, jiraKey, cardId, totalFields } = actionValue;
        const selectedValue = data.action.option;
        console.log(`Card pick: ${jiraKey} ${fieldKey} = ${selectedValue}`);

        const result = await updateJiraFields(jiraKey, { [fieldKey]: selectedValue });

        const session = cardSessions.get(cardId) || { jiraKey, totalFields, filled: {} };
        if (result.success) session.filled[fieldKey] = selectedValue;
        cardSessions.set(cardId, session);

        const isComplete = totalFields.every((f) => f in session.filled);

        if (isComplete) {
          cardSessions.delete(cardId);

          const summary = totalFields.map((f) => `**${f}**: ${session.filled[f]}`).join('\n');
          const completedCard = buildStatusCard(`✅ All fields set — ${jiraKey}`, summary, 'green');

          return {
            toast: { type: 'success', content: 'All fields completed!' },
            card: { type: 'raw', data: completedCard },
          };
        }

        return {
          toast: {
            type: result.success ? 'success' : 'error',
            content: result.success ? `Set ${fieldKey}: ${selectedValue}` : `Failed to set ${fieldKey}`,
          },
        };
      } catch (err) {
        console.error(err);
        return { toast: { type: 'error', content: 'Something went wrong' } };
      }
    },
  }),
});

function validateAndComputeChanges(session, rawFormValue) {
  const formValue =
    typeof rawFormValue === 'string' ? JSON.parse(rawFormValue || '{}') : rawFormValue || {};
  const changes = {};
  const validationErrors = [];

  for (const field of session.fields) {
    const rawSubmitted = formValue[field.id];
    const origValue = session.originalValues[field.id] || '';
    const origLabel = session.originalLabels[field.id] || '(empty)';

    if (field.type === 'text') {
      if (rawSubmitted === undefined) continue;
      const submitted = typeof rawSubmitted === 'string' ? rawSubmitted.trim() : String(rawSubmitted).trim();
      if (submitted === origValue) continue;

      if (field.id === 'customfield_14334' && submitted !== '') {
        const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(submitted);
        if (!emailOk) {
          validationErrors.push(`Invalid email format for ${field.label}: "${submitted}"`);
          continue;
        }
      }

      changes[field.id] = {
        label: field.label,
        payloadValue: submitted === '' ? null : submitted,
        oldLabel: origLabel,
        newLabel: submitted === '' ? '(cleared)' : submitted,
      };
      continue;
    }

    // Select, priority, or user (assignee)
    if (rawSubmitted === undefined || rawSubmitted === '') {
      continue;
    }

    const submitted = String(rawSubmitted);
    if (submitted === CLEAR_OPTION_VALUE) {
      if (!origValue) continue; // Already empty
      changes[field.id] = {
        label: field.label,
        payloadValue: null,
        oldLabel: origLabel,
        newLabel: field.type === 'user' ? 'Unassigned' : '(cleared)',
      };
      continue;
    }

    if (submitted === origValue) continue;

    const matchedOption = field.options.find((opt) => opt.id === submitted);
    if (!matchedOption) {
      validationErrors.push(`Invalid option selected for ${field.label}.`);
      continue;
    }

    changes[field.id] = {
      label: field.label,
      payloadValue: field.type === 'user' ? { accountId: submitted } : { id: submitted },
      oldLabel: origLabel,
      newLabel: matchedOption.label,
    };
  }

  return { changes, validationErrors };
}

async function handleFullEditorAction(data, actionValue) {
  const { action, cardId } = actionValue;
  const session = cardSessions.get(cardId);

  if (!session) {
    return {
      toast: { type: 'error', content: 'This form session has expired. Please run @Bug Triage Bot set again.' },
    };
  }

  const operatorOpenId = data.operator?.open_id;
  if (session.initiatorOpenId && operatorOpenId && operatorOpenId !== session.initiatorOpenId) {
    return {
      toast: { type: 'error', content: 'Only the user who opened this form can submit or cancel it.' },
    };
  }

  if (session.status === 'submitting') {
    return { toast: { type: 'info', content: 'Submission is already in progress...' } };
  }
  if (session.status === 'submitted') {
    return { toast: { type: 'info', content: 'This form has already been submitted.' } };
  }
  if (session.status === 'cancelled') {
    return { toast: { type: 'info', content: 'This editing session was already cancelled.' } };
  }

  if (action === 'cancel') {
    session.status = 'cancelled';
    const cancelledCard = buildStatusCard(
      `Cancelled — ${session.jiraKey}`,
      'Jira field update cancelled. No changes were made.',
      'grey'
    );
    return {
      toast: { type: 'info', content: 'Jira field update cancelled. No changes were made.' },
      card: { type: 'raw', data: cancelledCard },
    };
  }

  // Submit flow
  session.status = 'submitting';
  const { changes, validationErrors } = validateAndComputeChanges(session, data.action?.form_value);

  if (validationErrors.length > 0) {
    session.status = 'open';
    return {
      toast: { type: 'error', content: validationErrors[0] },
    };
  }

  const changedIds = Object.keys(changes);
  if (changedIds.length === 0) {
    session.status = 'submitted';
    const noChangeCard = buildStatusCard(
      `No Changes — ${session.jiraKey}`,
      `No fields were modified for **${session.jiraKey}**.`,
      'blue'
    );
    return {
      toast: { type: 'info', content: 'No changes detected.' },
      card: { type: 'raw', data: noChangeCard },
    };
  }

  const { status: statusChange, ...fieldChanges } = changes;
  const result =
    Object.keys(fieldChanges).length > 0
      ? await updateJiraFieldsById(session.jiraKey, fieldChanges)
      : { success: true, succeeded: [], failed: [] };

  if (statusChange) {
    const transitionResult = await transitionJiraIssue(session.jiraKey, statusChange.payloadValue.id);
    if (transitionResult.success) {
      result.succeeded.push('status');
    } else {
      result.success = false;
      result.failed.push({
        fieldId: 'status',
        label: statusChange.label,
        reason: transitionResult.reason,
      });
    }
    result.partial = result.succeeded.length > 0 && result.failed.length > 0;
  }

  if (result.success) {
    session.status = 'submitted';
    const summaryLines = result.succeeded.map(
      (id) => `• **${changes[id].label}**: ${changes[id].oldLabel} → ${changes[id].newLabel}`
    );
    const updatedCard = buildStatusCard(
      `✅ Updated — ${session.jiraKey}`,
      `Successfully updated Jira fields for **${session.jiraKey}**.\n\n${summaryLines.join('\n')}`,
      'green'
    );
    return {
      toast: { type: 'success', content: `Successfully updated Jira fields for ${session.jiraKey}.` },
      card: { type: 'raw', data: updatedCard },
    };
  }

  // Partial or full failure: allow user to adjust and retry or cancel
  session.status = 'open';
  const failedLines = result.failed.map((f) => `• **${f.label}**: ${f.reason}`);
  const succeededLines = (result.succeeded || []).map((id) => `• **${changes[id].label}**`);

  const failureDetails = [
    `❌ Failed to update some or all fields for **${session.jiraKey}**:`,
    ...failedLines,
  ];
  if (succeededLines.length > 0) {
    failureDetails.push('', '✅ Successfully updated:', ...succeededLines);
  }
  if (result.errorMessages?.length > 0) {
    failureDetails.push('', result.errorMessages.join('\n'));
  }

  const errorCard = buildStatusCard(
    `❌ Update failed — ${session.jiraKey}`,
    failureDetails.join('\n'),
    'red'
  );

  return {
    toast: {
      type: 'error',
      content: result.partial
        ? `Updated ${result.succeeded.length} field(s), but ${result.failed.length} failed.`
        : `Failed to update ${session.jiraKey}.`,
    },
    card: { type: 'raw', data: errorCard },
  };
}

console.log('🚀 Bug Triage set-bot started — listening for @mentions in threads');

async function reply(messageId, text) {
  await client.im.message.reply({
    path: { message_id: messageId },
    data: { msg_type: 'text', content: JSON.stringify({ text }) },
  });
}
