import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSources, toPhysical, diffModels, applyEdit, checkNativeEdit, deriveLayers, buildElements, defaultProfile } from '../dist/core.js';
const source = (origin: string, nodes: any[], extra = {}) => ({ origin, text: JSON.stringify({ nodes, ...extra }) });
const parse = (...nodes: any[]) => parseSources([source('graph.json', nodes)]);
const skeleton = source('skeleton.json', [{id:'r',children:[{id:'a'},{id:'b'}]}]);
const details = source('details.json', [{id:'a',label:'A',kind:'topic',description:'detail',children:[{id:'x'}]}]);

test('children: default parser rejects historical input, including before diff', () => {
  const m = parse({id:'r',parent:null},{id:'a',parent:'r@1'});
  assert.match(m.errors[0].message, /parent\/order are not supported/);
  assert.throws(() => toPhysical(m), /conflicts/);
});

test('unordered: floors and export keep document order while layout drops direct-child ranks', () => {
  const m = parse({id:'r',unordered:true,children:[{id:'b',children:[{id:'x'},{id:'y'}]},{id:'a'}]});
  assert.deepEqual(m.errors,[]);
  assert.deepEqual(deriveLayers(m).layers.map(l=>l.id),['b','a']);
  const elements = buildElements(m,defaultProfile).elements;
  const rank = (id: string) => elements.find(e=>e.data.id===id)!.data.order;
  assert.equal(rank('b'),null); assert.equal(rank('a'),null);
  assert.equal(rank('x'),1); assert.equal(rank('y'),2);
  const out = toPhysical(m);
  assert.equal(out.nodes[0].unordered,true);
  assert.deepEqual((out.nodes[0].children as any[]).map(n=>n.id),['b','a']);
  assert.deepEqual(toPhysical(parseSources([source('roundtrip',out.nodes)])),out);
});

test('unordered: composition fills the flag but still rejects differing child lists and boolean values', () => {
  const m = parseSources([skeleton,source('details.json',[{id:'r',unordered:true}])]);
  assert.deepEqual(m.errors,[]); assert.equal(deriveLayers(m).layers.length,2);
  assert.ok(parse({id:'r',unordered:true},{id:'r',unordered:false}).errors.some(e=>e.code==='field-conflict'));
  assert.ok(parse({id:'r',unordered:true,children:[{id:'a'},{id:'b'}]}, {id:'r',unordered:true,children:[{id:'b'},{id:'a'}]}).errors.some(e=>e.code==='children-conflict'));
  for (const unordered of [null,'true',1,[]]) assert.ok(parse({id:'r',unordered}).errors.length);
});

test('unordered: reordering is not a diff change, while nested ordered runs, content and moves remain visible', () => {
  const before = parse({id:'r',unordered:true,children:[{id:'a',children:[{id:'x'},{id:'y'}]},{id:'b'}]});
  const reordered = applyEdit(before,{op:'updateNode',id:'b',set:{before:'a'}});
  assert.equal(diffModels(before,reordered).changes.length,0);
  assert.deepEqual((toPhysical(reordered).nodes[0].children as any[]).map(n=>n.id),['b','a']);
  const nested = applyEdit(reordered,{op:'updateNode',id:'y',set:{before:'x'}});
  assert.equal(diffModels(before,nested).counts.changed,2);
  const moved = applyEdit(reordered,{op:'updateNode',id:'b',set:{parent:'a',before:null}});
  assert.equal(diffModels(before,moved).counts.moved,1);
  const content = applyEdit(reordered,{op:'updateNode',id:'b',set:{label:'new'}});
  assert.equal(diffModels(before,content).counts.changed,1);
});

test('unordered: toggling the flag through data edits preserves layers and survives a complete export', () => {
  const before = parse({id:'r',unordered:true,children:[{id:'a'},{id:'b'}]});
  const after = applyEdit(before,{op:'updateNode',id:'r',set:{data:{...before.index.get('r')!.data,unordered:false}}});
  assert.deepEqual(deriveLayers(after).layers,deriveLayers(before).layers);
  assert.deepEqual(diffModels(before,after).changes.map(c=>[c.id,c.fields]),[['r',['unordered']]]);
  assert.equal(toPhysical(after).nodes[0].unordered,false);
});

test('children: skeleton and details assemble regardless of source order, including upward attachment', () => {
  const a = parseSources([skeleton,details]), b = parseSources([details,skeleton]);
  assert.deepEqual(a,b); assert.deepEqual(a.errors,[]);
  assert.deepEqual(a.nodes.map(n=>n.id),['r','a','x','b']);
  assert.equal(a.index.get('a')!.parent,'r'); assert.equal(a.index.get('x')!.parent,'a');
  assert.equal(a.index.get('a')!.label,'A'); assert.equal(a.index.get('a')!.data!.description,'detail');
  assert.deepEqual(a.index.get('a')!.origins,['details.json','skeleton.json']);
  assert.ok(!('children' in a.index.get('r')!.data!));
});

test('children: identical repeats, complementary declarations within a file, and object key order are accepted', () => {
  const m=parse({id:'a',extra:{x:1,y:2}},{id:'a',description:'D',extra:{y:2,x:1}});
  assert.equal(m.nodes.length,1); assert.deepEqual(m.errors,[]);
  assert.equal(m.nodes[0].data!.description,'D');
  const two=parseSources([skeleton,details,source('repeated.json',JSON.parse(skeleton.text).nodes)]);
  assert.deepEqual(toPhysical(two),toPhysical(parseSources([skeleton,details])));
});

test('children: the same child-id sequence accepts nested complementary fields', () => {
  const m=parse({id:'r',children:[{id:'a'}]},{id:'r',children:[{id:'a',label:'A'}]});
  assert.deepEqual(m.errors,[]); assert.equal(m.index.get('a')!.label,'A');
});

for(const [name,left,right,code] of [
  ['membership',{children:[{id:'a'}]},{children:[{id:'b'}]},'children-conflict'],
  ['order',{children:[{id:'a'},{id:'b'}]},{children:[{id:'b'},{id:'a'}]},'children-conflict'],
  ['empty list',{children:[]},{children:[{id:'a'}]},'children-conflict'],
  ['scalar',{description:'x'},{description:'y'},'field-conflict'],
  ['null is a value',{note:null},{note:'value'},'field-conflict'],
  ['objects are atomic',{extra:{a:1}},{extra:{b:2}},'field-conflict'],
  ['arrays are atomic',{tags:['a']},{tags:['b']},'field-conflict'],
] as const) test(`children: ${name} conflicts without overwriting or list union`,()=>{
  const m=parseSources([source('left.json',[{id:'r',...left}]),source('right.json',[{id:'r',...right}])]);
  const error=m.errors.find(e=>e.code===code)!; assert.ok(error); assert.match(error.message,/left.json:nodes\[0\]/); assert.match(error.message,/right.json:nodes\[0\]/);
  assert.throws(()=>toPhysical(m),/conflicts/);
});

test('children: omitted list can be filled; empty strings, false, zero and null survive export',()=>{
  const m=parse({id:'a'},{id:'a',children:[{id:'b',empty:'',no:false,zero:0,nil:null}]});
  const out=toPhysical(m); const b=(out.nodes[0].children as any[])[0];
  assert.deepEqual([b.empty,b.no,b.zero,b.nil],['',false,0,null]);
  assert.deepEqual(toPhysical(parseSources([source('roundtrip.json',out.nodes,out)])),out);
});

test('children: duplicate placement, two parents and cross-fragment cycles are errors',()=>{
  assert.ok(parse({id:'r',children:[{id:'a'},{id:'a'}]}).errors.some(e=>e.code==='children-conflict'));
  assert.ok(parse({id:'p',children:[{id:'a'}]},{id:'q',children:[{id:'a'}]}).errors.some(e=>e.code==='parent-error'&&/two parents/.test(e.message)));
  const cyclic=parseSources([source('a.json',[{id:'a',children:[{id:'b'}]}]),source('b.json',[{id:'b',children:[{id:'a'}]}])]);
  assert.ok(cyclic.errors.some(e=>/parent cycle/.test(e.message))); assert.throws(()=>toPhysical(cyclic));
});

test('children: fragments at the top do not claim root placement; unmatched fragments are roots',()=>{
  const m=parse({id:'a',description:'D'},{id:'r',children:[{id:'a'}]},{id:'b'});
  assert.throws(() => toPhysical(m), /Expected one root, found 2: r, b/);
  assert.deepEqual(deriveLayers(m).layers.map(l=>l.id),['r','b']);
});

test('children: malformed descendants and mixed historical syntax are not silently dropped on export',()=>{
  for(const nodes of [[{id:'a',children:[{}]}],[{id:'a',children:'x'}],[{id:'a',children:[{id:'b',parent:'a'}]}],[{id:'a',parent:null,children:[{id:'b'}]}]]) {
    const m=parse(...nodes); assert.ok(m.errors.length); assert.throws(()=>toPhysical(m));
  }
});

test('children: leaf content changes do not mark ancestors; insertion does not mark shifted siblings',()=>{
  const before=parse({id:'r',children:[{id:'a',children:[{id:'leaf',description:'old'}]},{id:'b'}]});
  const after=parse({id:'r',children:[{id:'new'},{id:'a',children:[{id:'leaf',description:'new'}]},{id:'b'}]});
  const d=diffModels(before,after);
  assert.deepEqual(d.changes.map(c=>[c.id,c.kind]),[['new','added'],['leaf','changed']]);
});

test('children: reorder is visible in diff, including root order and edits without raw-data mirroring',()=>{
  const before=parse({id:'r',children:[{id:'a'},{id:'b'}]});
  const after=applyEdit(before,{op:'updateNode',id:'b',set:{before:'a'}});
  assert.deepEqual((toPhysical(after).nodes[0].children as any[]).map(n=>n.id),['b','a']);
  assert.ok(diffModels(before,after).changes.some(c=>c.fields?.includes('position')));
  assert.equal(diffModels(parse({id:'a'},{id:'b'}),parse({id:'b'},{id:'a'})).counts.changed,2);
});

test('children: moving an entire subtree preserves descendants, content and semantic edges',()=>{
  const before=parseSources([source('graph.json',[{id:'r',children:[{id:'a',children:[{id:'leaf',note:'keep'}]},{id:'b'}]}],{edges:[{source:'leaf',target:'b',kind:'uses'}]})]);
  assert.equal(checkNativeEdit(before,{op:'updateNode',id:'a',set:{parent:'b',before:null}}),null);
  const after=applyEdit(before,{op:'updateNode',id:'a',set:{parent:'b',before:null}});
  const round=parseSources([source('roundtrip.json',toPhysical(after).nodes,{edges:toPhysical(after).edges})]);
  assert.equal(round.index.get('a')!.parent,'b'); assert.equal(round.index.get('leaf')!.parent,'a');
  assert.equal(round.index.get('leaf')!.data!.note,'keep'); assert.equal(round.edges.length,1);
  assert.equal(diffModels(before,round).counts.moved,1);
  assert.equal(checkNativeEdit(after,{op:'updateNode',id:'a',set:{parent:null,before:null}}),'multiple-roots');
  assert.equal(checkNativeEdit(after,{op:'updateNode',id:'a',set:{before:'r'}}),'invalid-position');
});

test('children: numeric identities unify with string ids and arbitrary field names stay own properties',()=>{
  const m=parseSources([{origin:'g.json',text:'{"nodes":[{"id":1,"children":[{"id":2}],"__proto__":{"safe":true}},{"id":"2","description":"D"}]}'}]);
  assert.deepEqual(m.errors,[]); assert.equal(m.index.get('2')!.parent,'1');
  assert.ok(Object.hasOwn(toPhysical(m).nodes[0],'__proto__'));
});

test('children: identities with spaces, at signs and long tool paths survive parse, edit and export',()=>{
  const ids=['A Person','mail@example.com','a/'.repeat(50)];
  const m=parse({id:'r',children:ids.map(id=>({id}))});
  assert.deepEqual(m.errors,[]);
  const edited=applyEdit(m,{op:'updateNode',id:ids[2],set:{before:ids[0]}});
  const round=parseSources([source('roundtrip',toPhysical(edited).nodes)]);
  assert.deepEqual(round.errors,[]); assert.deepEqual(round.nodes.map(n=>n.id),['r',ids[2],ids[0],ids[1]]);
  assert.ok(parse({id:'   '}).errors.length);
});

test('children: explicit numeric placement remains supported by the runtime API',()=>{
  const m=parse({id:'r',children:[{id:'a'},{id:'b'}]});
  assert.equal(checkNativeEdit(m,{op:'addNode',id:'c',set:{parent:'r',order:2}}),'order-invalid');
  const out=applyEdit(m,{op:'addNode',id:'c',set:{parent:'r',order:1.5}});
  assert.deepEqual((toPhysical(out).nodes[0].children as any[]).map(n=>n.id),['a','c','b']);
});

test('children: portable bundle includes nested kinds and preserves existing profile colours',async()=>{
  const {toBundle}=await import('../dist/core.js');
  const m=parse({id:'r',kind:'root',children:[{id:'a',kind:'branch',children:[{id:'b',kind:'leaf'}]}]});
  const profile={nodePalette:{root:'#123456',branch:'#abcdef',unused:'#fedcba'},edgePalette:{uses:'#112233'}};
  const bundle=toBundle(m,profile);
  assert.equal(bundle.profile.nodePalette.branch,'#abcdef');
  assert.match(bundle.profile.nodePalette.leaf,/^#[0-9a-f]{6}$/);
  assert.equal(bundle.profile.nodePalette.unused,'#fedcba');
  assert.deepEqual(bundle.profile.edgePalette,profile.edgePalette);
  assert.deepEqual(Object.keys(profile.nodePalette),['root','branch','unused']);
  const round=parseSources([source('export.json',bundle.nodes)]);
  assert.equal(round.nodes.length,3);assert.deepEqual(round.errors,[]);
});
