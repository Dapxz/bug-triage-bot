require('dotenv').config();
const Lark = require('@larksuiteoapi/node-sdk');
const { parseSetCommand } = require('./commandParser');
const { resolveJiraKey, updateJiraFields, linkJiraIssue } = require('./jira');
const { FIELD_MAP } = require('./fieldMap');
const { buildMultiFieldPickerCard } = require('./cardBuilder');

const cardSessions = new Map(); // cardId -> { jiraKey, totalFields, filled: {} }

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
        const isSet = lower.startsWith('set');
        const isLink = lower.startsWith('link');

        // "find jira link" style search -- never triggered by set/link commands
        const isJiraSearchIntent =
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

        if (isSet) {
          const { fields, fieldsNeedingPicker } = parseSetCommand(commandText);

          const pickerFields = fieldsNeedingPicker.filter((k) => {
            const def = FIELD_MAP[k];
            return def && (def.type === 'select' || def.type === 'priority');
          });

          if (Object.keys(fields).length === 0 && pickerFields.length === 0) {
            await reply(message.message_id, USAGE);
            return;
          }

          const jiraKeys = await resolveJiraKey(client, message.chat_id, message.thread_id, {
            excludeMessageId: message.message_id,
          });

          if (jiraKeys.length === 0) {
            await reply(message.message_id, '❌ Could not find Jira issue in this thread.');
            return;
          }
          if (jiraKeys.length > 1) {
            await reply(
              message.message_id,
              `⚠️ Found multiple Jira links in this thread, can't tell which one to update:\n` +
                jiraKeys.map((k) => `${process.env.JIRA_BASE_URL}/browse/${k}`).join('\n')
            );
            return;
          }

          const jiraKey = jiraKeys[0];

          // 1. Text fields are written to Jira immediately
          if (Object.keys(fields).length > 0) {
            const result = await updateJiraFields(jiraKey, fields);
            const replyText = result.success
              ? `✅ Updated ${jiraKey}\n\nSet: ${result.applied.join(', ')}` +
                (result.problems.length ? `\n\n⚠️ Skipped:\n${result.problems.join('\n')}` : '')
              : `❌ Failed to update ${jiraKey}\n\n${JSON.stringify(result.error, null, 2)}`;
            await reply(message.message_id, replyText);
          }

          // 2. Dropdown fields -> ONE interactive card with all dropdowns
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

    // Fires when someone picks a value in a dropdown card
    'card.action.trigger': async (data) => {
      try {
        const { fieldKey, jiraKey, cardId, totalFields } = data.action.value;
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
          const completedCard = {
            schema: '2.0',
            config: { update_multi: true },
            header: { title: { tag: 'plain_text', content: `✅ All fields set — ${jiraKey}` } },
            body: { elements: [{ tag: 'markdown', content: summary }] },
          };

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

console.log('🚀 Bug Triage set-bot started — listening for @mentions in threads');

async function reply(messageId, text) {
  await client.im.message.reply({
    path: { message_id: messageId },
    data: { msg_type: 'text', content: JSON.stringify({ text }) },
  });
}
