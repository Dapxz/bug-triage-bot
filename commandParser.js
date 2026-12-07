function cleanValue(value) {
  const markdownLinkMatch = value.match(/^\[(.+?)\]\(.+?\)$/);
  if (markdownLinkMatch) return markdownLinkMatch[1];
  return value;
}

function parseSetCommand(commandText) {
  const lines = commandText.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines[0]?.toLowerCase() === 'set') lines.shift();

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

  return { fields, fieldsNeedingPicker };
}

module.exports = { parseSetCommand };