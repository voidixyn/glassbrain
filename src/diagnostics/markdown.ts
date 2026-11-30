// A Markdown code span needs a longer delimiter than any backtick run in its value.
function delimiter(text: string, minimum: number): string {
  let length = minimum;
  for (const run of text.matchAll(/`+/g)) length = Math.max(length, run[0].length + 1);
  return '`'.repeat(length);
}

export function codeBlock(text: string, indent: string, language = ''): string {
  const fence = delimiter(text, 3);
  return [indent + fence + language, ...text.split('\n').map(line => indent + line), indent + fence].join('\n');
}

export function literal(value: string): string {
  const text = /[\u0000-\u001f]|^\s|\s$|^$/.test(value) ? JSON.stringify(value) : value;
  const fence = delimiter(text, 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return fence + pad + text + pad + fence;
}

// Fallback messages can contain file names, arbitrary data, or host-provided prose.
export function plain(value: string): string {
  return value.replace(/[\\`*_\[\]<>#&~!|]/g, '\\$&').replace(/[\r\n]+/g, ' ');
}

export const list = (values: string[]) => values.map(literal).join(', ');

// Repeat a Markdown line or block without inserting empty list items.
export const each = <T>(items: readonly T[], text: (item: T) => string) => items.map(text).filter(Boolean).join('\n');

export const nextLine = (text: string) => text ? '\n' + text : '';
