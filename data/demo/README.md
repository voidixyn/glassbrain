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

The demo shows a one-line prompt to try for each native agent example. Open its run record below for the instructions and inputs that produced the saved snapshots. The [reading demo recordings](../reading-demo/README.md) include the original graph-authoring turn and an independent Markdown delivery for three examples. The two import examples retain their original files.

| | Made with | |
|---|---|---|
| [`boards/`](boards/RUN.md) | [Independent readings](../../docs/guides/parallel-reading.md) | docs and client journey maps linked in a third pass with discrepancies flagged |
| [`agent-stack/`](agent-stack/RUN.md) | task prompt and web research | agent stack skeleton, then descriptions and relationships checked against MCP and A2A specifications |
| [`flask/`](flask/RUN.md) | [Staged writing](../../docs/guides/passes.md) | Flask modules and public definitions with descriptions, calls and imports |
| [`agent-plan/`](agent-plan/RUN.md) | one recorded prompt | ordered decisions and failure paths from the first offline save through reconnect |
| [`how-agents-work/`](how-agents-work/RUN.md) | task prompt | calendar booking decisions, tool failures, retries and recovery |
| [`citations/`](citations/RUN.md) | task prompt | papers on retrieval-augmented generation and agent memory, grouped by cutoff date |
| [`graphify-flask/`](graphify-flask/RUN.md) | Graphify, no LLM | Graphify's own `graph.json`, imported with `convert` |
| [`mcp-wiki/`](mcp-wiki/RUN.md) | Markdown import | an LLM wiki (markdown + `[[links]]`), imported with `convert` |
| `glassbrain-src/` | `node scripts/gen-demo-data.mjs` | this repository's `src/` at 0.1.4 and 0.2.0-alpha.14 |

### How the examples were run

Each native example used one user message in a fresh OpenCode 1.19.0 session with `deepseek/deepseek-flash` and a locally installed glassbrain `0.2.0-alpha.18`. The English copy button reproduces that message. Flask and Boards had copies of the public source trees at the revisions linked in their prompts. The agent-stack session fetched the official specifications. The citations session produced a model-authored bibliography.

A dataset in another tool's format sets `"demo": { "convert": true }` in its `_profile.json`; the build converts it with
the same adapters as the CLI.

## `_profile.json`

The demo uses the CLI’s declarative profile reader: `appearance`, `nodePalette`,
`edgePalette`, `kindLabels` (shared by node and edge kinds), `detail`, `style`
(see [`schema/profile.schema.json`](../../schema/profile.schema.json)). Plus a `demo` block that
belongs to the demo page: `description` (one line, `{en, zh}`), `prompt` (an agent instruction copied as Markdown), `command` (a shell command run from the repository root, with an optional bilingual `commandNote` shown above it), `source` (an optional attribution for other datasets; relative links are repository paths), `assetBase` (where relative image
URLs in the docs resolve), `order`, `view` (initial look knobs) and `convert` (see above). Parsing always uses the
library's built-in `{nodes, edges}`.
