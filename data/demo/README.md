# Demo data

One convention; follow it and the demo picks new data up with no code change.

## Layout

```
<project>/<version>/**.json    one folder = one complete graph (sub-folders allowed)
<project>/_profile.json        optional: the project's declarative profile (see below)
<project>/_layout.json         optional: preset positions, `{ <version>: { <node id>: {x, y} } }`
diffable.json                  which versions can be compared with which
```

- **Folder names are the labels** in the UI. A number in front of a version name (`1-skeleton`)
  only sorts; that order is the timeline when browsing.
- **One graph = one folder.** Every `.json` in it goes to `parseSources` together.
- The same layout opens with the CLI: `npx glassbrain view data/demo/boards`.

## diffable.json

An array of groups of versions. Versions in one group can be compared; pick one and the
reference list offers the others in its groups (a version may be in several).

## The datasets

The demo shows the recorded task for each native agent example. Open its run record below for the instructions and inputs that produced the saved snapshots. The [reading demo recordings](../reading-demo/README.md) include the original graph-authoring turn and an independent Markdown delivery for four examples. The two import examples retain their original files.

| | Made with | |
|---|---|---|
| [`boards/`](boards/RUN.md) | [Independent readings](../../docs/guides/parallel-reading.md) | two independent inventories in one snapshot, then a product map with one entry per action and citations from both readings where available |
| [`agent-stack/`](agent-stack/RUN.md) | task prompt and official specifications | a five-area field guide, then a specification review and a worked example |
| [`flask/`](flask/RUN.md) | [Staged writing](../../docs/guides/passes.md) | Flask modules and public definitions with descriptions, calls and imports |
| [`agent-plan/`](agent-plan/RUN.md) | two turns | an offline collaboration design, then a revision for a lost acknowledgement |
| [`karamazov/`](karamazov/RUN.md) | full novel | plot by book and epilogue, with characters and chapter-grounded interpretations |
| [`graphify-flask/`](graphify-flask/RUN.md) | Graphify, no LLM | Graphify's own `graph.json`, imported with `convert` |
| [`mcp-wiki/`](mcp-wiki/RUN.md) | Markdown import | an LLM wiki (markdown + `[[links]]`), imported with `convert` |
| `glassbrain-src/` | `node scripts/gen-demo-data.mjs` | this repository's `src/` at 0.1.4 and 0.2.0 |

### How the examples were run

The five native examples were rerun with OpenCode, DeepSeek Flash, and glassbrain 0.2.0. Each format started in a fresh directory with the same task and source material. The project instructions specify the output files and snapshot names. Boards and Flask used the linked source revisions, the reading guide used the Garnett translation, and the agent stack used the official protocol documents. Offline notes preserves both turns in the same session for each format. The interface language changes controls and case descriptions. Both pages display the original English prompts, replies, and artifacts from the recorded runs.

A dataset in another tool's format sets `"demo": { "convert": true }` in its `_profile.json`; the build converts it with
the same adapters as the CLI.

## `_profile.json`

The demo uses the CLI’s declarative profile reader: `appearance`, `nodePalette`,
`edgePalette`, `kindLabels` (shared by node and edge kinds), `detail`, `style`
(see [`schema/profile.schema.json`](../../schema/profile.schema.json)). Plus a `demo` block that
belongs to the demo page: `description` (one line, `{en, zh}`), `prompt` (the recorded English Markdown instruction with the format on its own line), `followUp` (the second message for a revised pass), `command` (a shell command run from the repository root, with an optional bilingual `commandNote` shown above it), `source` (an optional attribution for other datasets; relative links are repository paths), `assetBase` (where relative image
URLs in the docs resolve), `order`, `view` (initial look knobs) and `convert` (see above). Parsing always uses the
library's built-in `{nodes, edges}`.
