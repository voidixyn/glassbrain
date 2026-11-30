# glassbrain CLI

Run `npx glassbrain` without arguments for the graph format and authoring workflow.

```bash
npx glassbrain <path>                   # write HTML and print its absolute path
npx glassbrain <path> --open            # also open the page in the browser
npx glassbrain diff <git-ref> <path>    # what changed since that commit
npx glassbrain lint <path>              # schema + structure checks, exit 1 on errors
npx glassbrain tree <path> --depth 3    # inspect containment and folded branches
npx glassbrain fix <path> --dry-run     # preview all repairs
npx glassbrain convert <path> [out]     # import → native JSON and index.html
```

`<path>` is a file, a folder, or `<git-ref>:<path>` (`HEAD~1:kg`, `main:graph.json`).
`npx glassbrain --help` lists every option; an unknown option is an error.
`validate` remains an alias of `lint`. The older `restructure` and `re-structure` commands retain path-based grouping and their original output names.
Use **Auto-fix** to preview repairs in the viewer.

**Exit codes:** 0 ok · 1 `lint` found errors (or warnings with `--strict`), or `diff --exit-code`
found changes · 2 a usage error or input that cannot be read. Notes about files that were found
but not read (a README next to the versions, a malformed `_profile.json`) go to stderr.

## view

Writes **one self-contained html file** (data inlined, no server, works from `file://`, safe
to send to someone) and prints its absolute path on stdout. Warnings and errors go to stderr.
`--out page.html` chooses the destination. Add `--open` to launch the browser.
Without `--out` the page goes to the system temp folder, readable only by you.

The viewer opens in the sector layout by default. Set `appearance.defaultView` to `"layers"` or `"flow"` to choose a different opening view.

A folder with two or more sub-folders that each hold JSON (`1-skeleton/`, `2-filled/`, …) and no
JSON of its own opens as **versions** (other files, like a README, are ignored). It opens on the
latest version; ‹ › (or the arrow keys) step through them with the transition, "compare with
previous" shows the two side by side. A `_profile.json` next to them sets colors and names; a
`_layout.json` (`{ "<version>": { "<id>": {x, y} } }`) pins positions.

## Tree fragments and composition

`nodes` supplies ordered tree fragments; every node has a stable `id`, optional `children`, and a recommended `kind`.
Ordinary fields are copied when absent, accepted when equal, and rejected when different. Objects and arrays
are whole field values, not deep patches; null, false, zero and empty strings are explicit values.

For `children`, compare only the direct child id sequence. `[a,b]` and `[b,a]` conflict, as do `[a,b]` and
`[a,c]`. Nested fields on the same child are composed separately. Omit `children` to leave it unspecified;
`children: []` explicitly declares a leaf. No concatenation, list union, or last-writer-wins occurs.

A skeleton can contain `{"id":"auth"}` while a detail file has
`{"id":"auth","description":"Authentication","children":[{"id":"login"}]}` at its top level.
The result places the completed auth subtree inside the skeleton. A fragment's top-level position does not
claim that it must be a root. Exactly one node in each nonempty composed pass must be parentless. Two different parents or a cycle are errors.
Repeated declarations within a file follow the same rules as declarations across files.

Use the root's children to specify the reading order across files. Lint reports all root IDs under
`multiple-roots` when a pass has more than one. Auto-fix places those branches under a common root.

Composition fills one snapshot; it does not apply updates. Changing fields, deleting nodes, moving branches,
or reconciling two different structures belongs in the next complete pass. Removing a skeleton reference
while leaving its detail fragment makes that fragment a root; remove both to delete the node.

### Updating older native graphs

In 0.1.4 a node could name its parent and layer directly:

```json
{"nodes":[{"id":"app"},{"id":"login","parent":"app","layer":"ui"}]}
```

In 0.2.0 the parent lists its children in reading order:

```json
{"nodes":[{"id":"app","children":[{"id":"login"}]}]}
```

Keep the same IDs and relationship edges. Remove explicit `contains` edges and authored `layer` or `order` fields. Each nonempty snapshot needs one root after its files are combined. Run `npx glassbrain lint <path>` on the updated snapshot. Use `convert` for importing external formats.

## diff

```bash
npx glassbrain diff kg                    # working tree vs. HEAD
npx glassbrain diff HEAD~3 kg             # vs. any commit
npx glassbrain diff old.json new.json     # two files or folders
```

Prints added / removed / changed / moved nodes and added / removed edges.
Use `--out compare.html` to save the side-by-side page or `--open` to preview it in the browser.
`--json` for programs, `--all` for every line, `--exit-code` to fail CI when anything
changed, `--ignore a,b` for fields that change on every rebuild.

Nodes are matched by `id`, edges by their two ends plus `kind`. A node whose containing node changed
is reported as **moved**, not as removed + added. Edges pointing at a node that does not exist
are left out of the comparison (`lint` reports them).

`--json` prints `{ before, after, nodes: { added, removed, changed, moved, merged, kept }, edges:
{ added, removed, kept }, changes, edgeChanges }`; `merged` counts old nodes that map onto one new
node (only with a matching `key` in the library; the CLI matches by id, so it is 0).

## lint

Checks every JSON file against [`schema/graph.schema.json`](../schema/graph.schema.json) (and
`_profile.json` against [`schema/profile.schema.json`](../schema/profile.schema.json)), then
the merged graph: dangling edges, conflicting fields or child-id sequences, duplicate children, multiple parents, cycles,
JSON files that are not graphs. Errors exit 1; `--strict` makes warnings exit 1 too.
For multi-pass input, lint checks structural integrity in every version and reports
quality findings for the latest version. The viewer shows findings for the selected version.
The CLI writes an English Markdown report. The HTML checks panel renders that same
source under **Graph lint**, with severity headings, bold rule codes, nested lists
and fenced commands. [Data review](guide.md) runs in library hosts that supply domain rules. Every affected ID appears in the default report. Counts refer to
findings. Use `--json` for the individual records. On the latest version the panel
shows the input's lint report. After an edit or a version change it describes the
displayed snapshot.

Each child contributes `1 + 2P/(1 + P)` to its parent's branch pressure, where
`P` is the child's pressure. Leaves have zero pressure. Unary chains pass their
child's pressure through. A fork above 12 is info, above 15 is a warning.

Sibling shape still uses the original kind-labelled distance, mean, dispersion and
template support. At an original score of 0.20, lint reports info. It upgrades to
warn when the score still reaches 0.20 after weighting each pair's squared
deviation by `1 − 1/(leavesA × leavesB)`. Pairs and incompletely typed
subtrees remain unassessed. The original `score`, `shape.peak` and `regularity`
keep their meaning.

Node and edge vocabularies are measured separately using Hill diversity at q=1/2.
For at least 10 typed records, `F = (sum sqrt(n / N))² / ln(N)` above 2 is info
and above 3 is a warning. Review possible synonyms while retaining distinct kinds.
Missing node colors warn. Similar colors are info.
`tree --json` includes vocabulary counts, missing kinds and branch measurements.
The HTML checks panel uses the same rules on the complete current graph, independent
of layers or filters.

## fix

`glassbrain fix <path> --dry-run` previews the same Markdown report shown in the viewer.
When an automatic repair is available, choose Auto-fix in the Graph lint header to preview the plan. Cancel returns to lint. Apply creates a new pass and enables comparison with its source. Export downloads the selected pass with its profile.

The CLI writes the new pass with a `-fix` suffix after checking its serialized graph and profile with the strict lint rules. An unresolved error blocks the new pass. Safe edits can be saved alongside remaining warnings, which still give exit status 1. If there are no edits, no pass is created. Info remains available for editorial review.

Review the proposed IDs before applying. Wide or uneven branches may gain range groups in reading order. Kind consolidation requires editorial review. Frequency alone cannot identify synonyms. Missing edge endpoints become reference-only nodes. A duplicate edge keeps its differing source records as evidence.

## Formats

Use `convert <source> [out-dir]` to import external data. It writes native JSON, runs the same checks as `view`, and writes `index.html` beside the graph. With multiple versions the page includes all passes. Stdout gives the absolute HTML path. Add `--open` to launch it. A failed check leaves the JSON available for repair and exits 1 without producing a page; `--strict` also blocks on warnings.

Choose a new or empty directory for the result. Omitting it creates a private temporary output directory. Use that directory with `view`, `lint`, `diff`, `tree` or `fix`. Only `convert` imports external formats. It detects them from content; use `--format <id>` to override detection.

| Format | id | Containment comes from | Edges |
|---|---|---|---|
| glassbrain `{nodes, edges}` | `native` | nested `children` | as written |
| [Graphify](https://github.com/Graphify-Labs/graphify) `graphify-out/graph.json` | `graphify` | `contains`, `method`, `rationale_for`; then source file → folder | every other `relation`; `confidence_score` → weight |
| [Understand-Anything](https://github.com/Egonex-AI/Understand-Anything) `.ua/knowledge-graph.json` | `understand-anything` | `contains`, `contains_flow`, `flow_step`, `categorized_under`; architecture layers; then folder | every other `type`; `backward` edges are flipped |
| [MCP memory](https://github.com/modelcontextprotocol/servers/tree/main/src/memory) `memory.jsonl` (or `read_graph` JSON) | `memory` | `entityType` groups | relations; observations → detail panel |
| Markdown folder (Obsidian, LLM wiki) | `obsidian` | folders | `[[wikilinks]]` and links to `.md`; frontmatter `title` / `type` / `tags` |

The same converters are a library entry point, for a page of your own:

```ts
import { adapt } from 'glassbrain/adapters';
import { defineProfile, parseSources } from 'glassbrain';

const { sources, profile } = adapt(files);            // files: { path, text }[]
const model = parseSources(sources, defineProfile({ id: 'mine', ...profile }));
```

## Size

Measured with `node scripts/scale.mjs` on an Apple M4 laptop (headless Chrome 155, device pixel
ratio 2, layout on the main thread as in the generated page):

| graph | size | ready | of which layout | pan frame (med / p90) | zoom frame (med / p90) | heap |
|---|---|---|---|---|---|---|
| synthetic 1000 | 1000 nodes, 1400 edges | 1.1 s | 701 ms | 16.7 / 16.7 ms | 16.7 / 16.7 ms | 21 MB |
| synthetic 3000 | 3000 nodes, 4200 edges | 3.1 s | 2.5 s | 16.7 / 16.7 ms | 16.7 / 16.7 ms | 50 MB |
| synthetic 5000 | 5000 nodes, 7000 edges | 4.7 s | 3.7 s | 16.7 / 16.7 ms | 16.7 / 16.7 ms | 79 MB |
| synthetic 10000 | 10000 nodes, 14000 edges | 9.7 s | 7.8 s | 33.3 / 33.4 ms | 16.7 / 33.4 ms | 150 MB |
| [Graphify's own source graph](https://github.com/Graphify-Labs/graphify/releases/tag/v0.9.92) (v0.9.92 release asset) | 3789 nodes, 5213 edges | 7.7 s | 6.6 s | 16.7 / 16.7 ms | 16.7 / 16.7 ms | 66 MB |

*ready* is from opening the page to the first layout (parsing, building, layout); *of which layout*
is the layout alone. A frame of 16.7 ms is 60 fps. The synthetic graphs are three levels of
containment with 1.4 semantic edges per node; a real graph can take longer than a synthetic one
of the same size (Graphify's: 6.6 s at 3.8k nodes). In the generated page the layout runs on the
main thread, so the page is busy until *ready*; inside your own app pass the worker pool
(`glassbrain/layout/worker-pool`) and it stays responsive while laying out.

The synthetic benchmark writes one graph JSON file, but still uses the default divide-and-conquer
layout: independent containment trees are laid out separately, then arranged together. The 10,000-node
case has 33 top-level groups. Partitioning follows structure, not file boundaries; splitting the same
graph across JSON files does not by itself create more layout components. These measurements do not
cover worker-pool execution or establish a node-count limit: structure, edge density, and hardware
affect both readiness and interaction speed.
