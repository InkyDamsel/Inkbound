export function parseCsv(text: string, strict = false): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (char === '"' && quoted && next === '"') { value += '"'; index += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === ',' && !quoted) { row.push(value); value = ''; }
    else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && next === '\n') index += 1;
      row.push(value);
      if (row.some((cell) => cell.trim())) rows.push(row);
      row = [];
      value = '';
    } else value += char;
  }
  if (strict && quoted) throw new Error('Unclosed quoted CSV field.');
  row.push(value);
  if (row.some((cell) => cell.trim())) rows.push(row);
  if (rows.length < 2) return [];
  const headers = rows[0].map((header, index) => header.trim() || `Column ${index + 1}`);
  if (strict && new Set(headers.map((header) => header.toLowerCase())).size !== headers.length) throw new Error('Duplicate CSV headers.');
  if (strict && rows.slice(1).some((cells) => cells.length !== headers.length)) throw new Error('CSV row does not match the header columns.');
  return rows.slice(1).map((cells) => headers.reduce<Record<string, string>>((record, header, index) => {
    record[header] = cells[index]?.trim() ?? '';
    return record;
  }, {}));
}
