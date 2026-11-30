// The same English word rule for prose, code, and authored text in the graph.
// Markdown tokens expose link captions and code, without counting markup or link destinations.
import MarkdownIt from 'markdown-it';

const md = new MarkdownIt({ html: false });
function textWords(text) {
  return (text.match(/[\p{L}\p{N}]+(?:['’_-][\p{L}\p{N}]+)*/gu) ?? []).length;
}
function visibleText(tokens) {
  return tokens.map(token => {
    if (token.children) return visibleText(token.children);
    if (token.type === 'text' || token.type === 'code_inline') return token.content;
    if (token.type === 'code_block' || token.type === 'fence') return '\n' + token.content + '\n';
    return token.block || token.type.endsWith('break') ? '\n' : '';
  }).join('');
}
export function readingDocument(source) {
  const env = {};
  const tokens = md.parse(source, env);
  const ids = new Set();
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== 'heading_open') continue;
    const label = tokens[i + 1].content.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s+/g, '-');
    let id = label;
    for (let n = 1; ids.has(id); n++) id = label + '-' + n;
    ids.add(id);
    tokens[i].attrSet('id', id);
  }
  return { html: md.renderer.render(tokens, md.options, env), words: textWords(visibleText(tokens)) };
}
const structural = new Set(['id', 'target', 'parent', 'children', 'order', 'unordered', 'layer', 'kind', 'label', 'flags']);

// Labels are plain text in the viewer. Escape Markdown punctuation so identifiers
// such as __init__ and literal brackets survive the projection unchanged.
const literal = value => String(value).replace(/[\\`*_\[\]<>~#!&|]/g, '\\$&');

function fieldText(value) {
  if (value == null) return '';
  if (Array.isArray(value)) return value.map(fieldText).join('\n\n');
  if (typeof value === 'object') {
    return Object.entries(value).map(([key, item]) => literal(key) + ' — ' + fieldText(item)).join('\n\n');
  }
  return String(value);
}

export function graphMarkdown(model, profile) {
  const names = new Map();
  const children = new Map();
  const seen = new Set(), duplicates = new Set();
  for (const node of model.nodes) {
    if (seen.has(node.label)) duplicates.add(node.label);
    seen.add(node.label);
    if (node.parent == null) continue;
    if (!children.has(node.parent)) children.set(node.parent, []);
    children.get(node.parent).push(node);
  }
  for (const node of model.nodes) {
    const name = node.label || node.id;
    names.set(node.id, literal(duplicates.has(name) && name !== node.id ? name + ' (' + node.id + ')' : name));
  }
  const nameOf = id => names.get(id) ?? literal(id);
  const kindOf = item => profile?.kindLabels?.[item.kind] ?? item.kind;
  const skip = new Set(profile?.detail?.skip);
  function fields(item, edge = false) {
    return Object.entries(item.data ?? {}).filter(([key, value]) =>
      !structural.has(key) && !(edge && key === 'source') && !skip.has(key) &&
      !(key === 'name' && value === item.label) && value != null
    ).map(([key, value]) => key === 'description' ? fieldText(value) : literal(key) + ' — ' + fieldText(value));
  }

  const blocks = [];
  for (const node of model.nodes) {
    const name = nameOf(node.id), kind = kindOf(node);
    blocks.push('## ' + name + (kind ? ' (' + literal(kind) + ')' : ''), ...fields(node));
    const group = children.get(node.id);
    if (!group) continue;
    const relations = group.map(child => '- ' + name + ' contains ' + nameOf(child.id) + '.');
    if (!node.data?.unordered && group.length > 1 && group.every(child => Number.isFinite(child.order))
        && new Set(group.map(child => child.order)).size === group.length) {
      const sorted = [...group].sort((a, b) => a.order - b.order);
      for (let i = 1; i < sorted.length; i++) {
        relations.push('- ' + nameOf(sorted[i - 1].id) + ' precedes ' + nameOf(sorted[i].id) + '.');
      }
    }
    blocks.push(relations.join('\n'));
  }
  for (const edge of model.edges) {
    const relation = [...new Set([kindOf(edge), edge.label].filter(Boolean))].map(literal).join(' · ');
    blocks.push('- ' + nameOf(edge.source) + ' links to ' + nameOf(edge.target) + (relation ? ' (' + relation + ')' : '') + '.',
      ...fields(edge, true));
  }
  return blocks.join('\n\n');
}

export function graphStats(model, profile) {
  return {
    words: textWords(visibleText(md.parse(graphMarkdown(model, profile), {}))),
    nodes: model.nodes.length,
    parentLinks: model.nodes.filter(node => node.parent != null).length,
    edges: model.edges.length,
  };
}
