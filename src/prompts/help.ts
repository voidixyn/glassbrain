/** Help is also the format spec: an agent told only "run `npx glassbrain` first" must be able to write a valid graph from it. */
export const helpText = (graphSchema: string, profileSchema: string, guides: string) => `glassbrain: open, diff and lint a knowledge graph, written as plain JSON.

[ DATA ]
  Handwrite your graph in JSON. Do not use a script to generate it.
    { "nodes": [
      { "id": "start", "label": "Start", "kind": "folder", "children": [      // the root
        { "id": "login", "label": "Login", "kind": "file",                     // first child
        "description": "Checks the password, then opens a session.",            // markdown
        "owner": "auth" },                                       // any other field: kept, shown
        { "id": "db", "label": "DB", "kind": "file" } ] } ],                  // second child
    "edges": [
      { "source": "login", "target": "db", "kind": "uses" } ] }

  GUIDELINES
    * \`id\` identifies a node; nest it in \`children\` in reading order. Recommend \`kind\` for its category.
    * Usually aim for 5 or fewer direct children. Group by subject and keep natural collections together.
    * Reuse consistent node and edge kinds; check their distributions with tree.
    * Keep depth and detail meaningful. Lint flags structural imbalance as \`bad-structure\`.
    * Put supporting details in descriptions. Extra fields are kept and shown.

  Full schema: ${graphSchema}

[ STRUCTURE ]
  Start with one graph. Its JSON files can share a folder.

  To expand a, start in a.json. Write its subtree in \`nodes\` and leave {"id":"a"} in the parent's \`children\`.
  For revisions, use one folder per pass in reading order by folder name. Each pass holds a complete graph.

    kg/
    ├── _profile.json             colors, shared by every pass (see [ APPEARANCE ])
    ├── 1-draft/outline.json      root lists its children in order: [{"id":"a"},{"id":"b"}]
    ├── 1-draft/a.json            expands a: {"nodes":[{"id":"a","children":[{"id":"c"}]}]}
    └── 2-revised/graph.json      optional next pass: copy the previous graph, then edit

  Within a pass, fragments with the same id fill missing fields. Conflicting values or child-id sequences are errors.
  Each nonempty pass must form one tree after all files are combined.

[ APPEARANCE ]
  kg/_profile.json, shared by every pass, also when opening a pass file directly.
  A local pass profile overrides it; an exported bundle carries its own profile.

  COLORS  one entry per kind you use. A kind without an entry is drawn as skeleton —
  every uncoloured kind looks the same, so lint reports it as a warning.
    { "nodePalette": { "file": "#6366f1", "folder": "#94a3b8" },
      "edgePalette": { "uses": "#2563eb" } }
    Colors closer than 10 in Lab distance read as one kind (lint notes it).

  VIEW   set { "appearance": { "defaultView": "layers" } } to choose the opening view ("layers" or "flow").
    Only sets the opening state; use the page switches to change it.

  Full schema: ${profileSchema}

[ COMMANDS ]
  * Always lint before handing over; view refuses graphs with errors. *

  glassbrain <path>                    write one html page, print its path (passes play as steps)
  glassbrain view <path>               the same page, spelled out (a path is required)
  glassbrain lint <path>               report errors, warnings and info; exit 1 on errors
  glassbrain tree <path>               log the containment tree as text
  glassbrain tree <path> --path <id>   inspect one branch
  glassbrain fix <path> --dry-run      preview changes to the affected IDs
  glassbrain fix <path>                save safe edits in a new -fix pass; list remaining warnings
                                       review grouped branches with diff; keep distinct kinds
  glassbrain diff <old> <new>          only what changed between two graphs
  glassbrain diff <git-ref> <path>     the same graph at an earlier commit (default HEAD)
  glassbrain convert <path> [out-dir]  import to native JSON + index.html (temp dir by default)

  <path> is a file, a folder, or <git-ref>:<path> (HEAD~1:kg/graph.json). Use convert for Graphify,
  Understand-Anything, memory.jsonl and markdown folders. Other commands read native graphs.

[ OPTIONS ]
  --json              machine-readable output (lint, tree, diff, fix)
  --strict            warnings fail too (lint, view, convert)
  --depth <n>         tree: levels to expand (default 3)
  --path <id>         tree: one node, its ancestors and its subtree
  --orphans           tree: only nodes with no parent
  --dry-run           fix: print the plan, write nothing
  --out <file.html>   write the page here instead of a temp file (view, diff)
  --open / --no-open  open the HTML in a browser (view, diff, convert; default off)
  --exit-code         exit 1 when anything changed (diff)
  --all               list every change (diff); lint always lists all findings
  --ignore <a,b>      fields that do not count as a change (diff)
  --format <id>       convert: force native, graphify, understand-anything, memory, obsidian
  -h, --help / -v, --version   this help / the version
  Advanced Guides (passes, tree structure, ordered steps, independent readings): ${guides}
`;
