function cleanValue(value) {
  const markdownLinkMatch = value.match(/^\[(.+?)\]\(.+?\)$/);
  if (markdownLinkMatch) return markdownLinkMatch[1];
  return value;
}

function parseSetCommand(commandText) {
  const lines = commandText.split('\n').map((l) => l.trim()).filter(Boolean);
  let explicitIssueKey = null;

  if (lines[0]) {
    const setHeaderMatch = lines[0].match(/^set(?:\s+([A-Za-z]+-\d+))?$/i);
    if (setHeaderMatch) {
      explicitIssueKey = setHeaderMatch[1] ? setHeaderMatch[1].toUpperCase() : null;
      lines.shift();
    }
  }

  const fields = {};
  const fieldsNeedingPicker = [];

  for (const line of lines) {
    if (!line.includes(':')) {
      fieldsNeedingPicker.push(line.trim().toLowerCase());
      continue;
    }
    const [key, ...rest] = line.split(':');
    if (!key || rest.length === 0) continue;
    fields[key.trim().toLowerCase()] = cleanValue(rest.join(':').trim());
  }

  return { explicitIssueKey, fields, fieldsNeedingPicker };
}

function parseCommentCommand(commandText) {
  let body = commandText.replace(/^(?:set\s+)?comment\b/i, '').trim();
  let explicitIssueKey = null;

  const keyMatch = body.match(/^([A-Za-z]+-\d+)(?:\s+([\s\S]*))?$/);
  if (keyMatch) {
    explicitIssueKey = keyMatch[1].toUpperCase();
    body = (keyMatch[2] || '').trim();
  }

  // Strip matching outer double quotes if the user wrapped the whole comment (e.g. set comment "...")
  if (body.length >= 2 && body.startsWith('"') && body.endsWith('"')) {
    body = body.slice(1, -1).trim();
  }

  return { explicitIssueKey, commentText: body };
}

module.exports = { parseSetCommand, parseCommentCommand };