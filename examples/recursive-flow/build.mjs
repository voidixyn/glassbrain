// Run from the repository root after npm run build.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const out = 'output/flow';
const profile = { appearance: { defaultView: 'flow' }, nodePalette: { system: '#328db4', stage: '#439272', operation: '#d29838', check: '#485064' },
  edgePalette: { revision: '#94587b', residual: '#9a7295', 'encoder-memory': '#5089b1', 'position-input': '#689880' } };
const node = (id, label, kind, children, extra) => ({ id, label, kind, ...(children && { children }), ...extra });
const edge = (source, target, kind) => ({ source, target, kind });
const pipeline = {
  nodes: [node('publish', 'Publication', 'system', [
    node('brief', 'Accept pitch', 'stage'),
    node('edit', 'Edit', 'stage', [node('read', 'Review', 'operation'), node('revise', 'Revise', 'operation')]),
    node('issue', 'Publish', 'stage', [node('proof', 'Proof', 'operation'), node('verify', 'Release checks', 'operation', [
      node('type', 'Typesetting', 'check'), node('link', 'Links', 'check'), node('sign', 'Sign off', 'check')])]),
  ])],
  edges: [edge('sign', 'edit', 'revision')],
};
function put(dir, graph) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'graph.json'), JSON.stringify(graph));
  writeFileSync(join(dir, '_profile.json'), JSON.stringify(profile));
}
function page(name, dir) {
  execFileSync(process.execPath, ['dist/cli/glassbrain.js', 'view', dir, '--no-open', '--out', join(out, name + '.html')], { stdio: 'inherit' });
}
const history = join(out, 'Publication');
put(join(history, '01-draft'), pipeline);
const draft = structuredClone(pipeline);
delete draft.nodes[0].children[2].children[1].children;
draft.edges = [];
const revision = join(out, 'publication-history');
put(join(revision, '01-draft'), draft);
put(join(revision, '02-release-checks'), pipeline);
page('flow', revision);
const expanded = structuredClone(pipeline);
const details = (path, depth) => Array.from({ length: 8 }, (_, i) => {
  const id = path + '-' + (i + 1);
  return node(id, ['Material','Sources','Evidence','Wording','Figures','Citations','Terms','Format'][i], 'check', depth > 1 ? details(id, depth - 1) : undefined);
});
expanded.nodes[0].children[1].children[0].children = details('read', 4);
put(join(history, '02-review-details'), expanded);
page('growth', history);

// The two streams have a reading order. Encoder memory is a separate semantic input.
// Each repeated block describes one iteration; its repeat count is model data.
const transformer = { nodes: [], edges: [] };
function stream(prefix, decoder) {
  const step = (id, label, kind = 'operation', children, extra) => node(prefix + id, label, kind, children, extra);
  const residual = (id, name, operation) => {
    transformer.edges.push(edge(prefix + id, prefix + id + '-sum', 'residual'));
    return step(id, name, 'operation', [step(id + '-norm', 'Norm', 'check'), step(id + '-op', operation, 'check'), step(id + '-sum', 'Add', 'check')]);
  };
  const blocks = [residual('self', decoder ? 'Masked self-attention' : 'Self-attention', decoder ? 'Masked MHA' : 'MHA')];
  if (decoder) blocks.push(residual('cross', 'Cross-attention', 'Cross MHA'));
  blocks.push(residual('ff', 'Feed-forward', 'FFN'));
  const inputs = step('input', decoder ? 'Shifted target' : 'Source sequence', 'operation',
    [step('emb', 'Embeddings', 'check'), step('pos', 'Positional encoding', 'check')]);
  transformer.edges.push(edge(prefix + 'pos', prefix + 'sum', 'position-input'),edge(prefix + 'emb', prefix + 'sum', 'position-input'));
  const stages = [step('embed', 'Input representation', 'stage', [inputs, step('sum', 'Add', 'operation')]),
    step('repeat', 'Blocks x N', 'stage', blocks, { description: 'Apply the sublayers in order and repeat the block N times.' }),
    step('out', decoder ? 'Output prediction' : 'Encoder memory', 'stage', decoder ? [step('norm', 'Norm'), step('linear', 'Linear'), step('predict', 'Predict')] : [step('norm', 'Norm')])];
  return step('stream', decoder ? 'Decoder' : 'Encoder', 'system', stages);
}
transformer.nodes = [node('transformer', 'Transformer', 'system', [stream('e-', false), stream('d-', true)])];
transformer.edges.push(edge('e-norm', 'd-cross', 'encoder-memory'));
const modelDir = join(out, 'Transformer');
put(modelDir, transformer);
page('transformer', modelDir);

