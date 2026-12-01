# glassbrain

**Know what your agent knows.**

Ask your agent to map a codebase, reconcile two sources, read a novel, or revise a plan. Add `using npx glassbrain` to the prompt. Open the HTML file to explore what it found and compare what changed between passes.

![An agent prompt ending with “flag where the docs and UI disagree, using npx glassbrain”](docs/media/composer.jpg)

[Agents write it](#1-a-brain-your-agent-can-write) · [Humans read it](#2-read-it-like-a-brain-scan) · [Every brain](#3-every-brain-on-demand) · [Try it](#4-try-it-yourself) · [Docs](#docs)

## 1. A brain your agent can write

[**Explore the examples →**](https://voidixyn.github.io/glassbrain/) Choose an example for a prompt to try or an import command to run. Pick a version to explore that pass.

For **4ga Boards**, open **inventories** to see the documentation and client readings together. Switch to **merged** to explore actions by product area. Open an action to check its source evidence.

![Two source inventories become one product map of 4ga Boards](docs/media/grow.webp)

An agent writes two arrays. Nested `children` give the graph its hierarchy and reading order. Edges connect nodes across branches.

```json
{
  "nodes": [{
    "id": "src", "children": [
      { "id": "login", "label": "login.ts", "kind": "file" },
      { "id": "db", "label": "db.ts", "kind": "file" }
    ]
  }],
  "edges": [{ "source": "login", "target": "db", "kind": "uses" }]
}
```

Each pass is a complete snapshot. A sibling `_profile.json` assigns colors to kinds. The agent can run `npx glassbrain lint kg/` to check for missing endpoints, conflicting definitions, and structural issues before exporting. [Format and composition](docs/cli.md#tree-fragments-and-composition) · [JSON Schema](schema/graph.schema.json)

## 2. Read it like a brain scan

[**Switch between Markdown and glassbrain →**](https://voidixyn.github.io/glassbrain/compare.html) Explore a task as an interactive graph or read the document DeepSeek wrote in a separate run. [Run records](data/reading-demo/README.md)

### See what changed

Step from one pass to the next to watch new nodes grow from their parents. Open Compare to inspect both versions side by side. Matching nodes line up, and additions, removals, edits and moves are marked.

![The agent-stack skeleton and filled pass in Compare, with descriptions and protocol relationships added](docs/media/compare.webp)

### Follow a sequence or explore a layer

In **Flow** (left), follow two collaborators editing a shared note offline and reconnecting. In **Layers** (right), explore Flask’s public API by module and trace the calls that handle a request.

![Full Demo 1 screenshots of offline notes in Flow and Flask in Layers.](docs/media/flow-and-layers.webp)

## 3. Every brain, on demand

### Good at

| When you want to… | Open the example |
|---|---|
| Follow a request through a codebase, or see how its structure changed between revisions | [Flask functions and calls](https://voidixyn.github.io/glassbrain/?snapshot=flask/1-map) · [glassbrain’s own source](https://voidixyn.github.io/glassbrain/?snapshot=glassbrain-src/2-later) |
| Check where product documentation and implementation disagree | [Boards capability maps and discrepancies](https://voidixyn.github.io/glassbrain/?snapshot=boards/2-merged) |
| Read a novel by book, character, and theme | [The Brothers Karamazov](https://voidixyn.github.io/glassbrain/compare.html?snapshot=karamazov/1-guide) |
| Learn a field by connecting roles, protocols, and an example | [Agent stack and specifications](https://voidixyn.github.io/glassbrain/?snapshot=agent-stack/2-filled) |
| Review a design after a new requirement | [Compare the offline sync plans](https://voidixyn.github.io/glassbrain/compare.html?snapshot=agent-plan/2-revised) |
| Explore a graph or linked notes you already have | [Graphify’s Flask export](https://voidixyn.github.io/glassbrain/?snapshot=graphify-flask/graphify-out) · [MCP wiki](https://voidixyn.github.io/glassbrain/?snapshot=mcp-wiki/notes) |

The five native examples used OpenCode and DeepSeek. The two imports keep their original sources. The source example compares glassbrain 0.1.4 with 0.2.0 using snapshots generated from code. [Example sources and run records](data/demo/README.md#the-datasets)

### Not good at

**Prototyping an interface.** A graph can describe screens, states and navigation. To judge whether a control is easy to find or a gesture feels right, try it in a working prototype.

## 4. Try it yourself

**With an agent.** Give a terminal-capable agent a task and ask it to use `npx glassbrain`. The CLI supplies the format and workflow. The resulting HTML opens locally and can be shared as a single file.

> Map user tasks from the docs and the UI. Flag where they disagree, using `npx glassbrain`.

**With existing data.** Open native snapshots, compare against Git, or import Graphify, Understand-Anything, MCP memory or an Obsidian vault.

```bash
npx glassbrain kg/ --open
npx glassbrain diff HEAD~1 kg/ --open
npx glassbrain convert graphify-out/graph.json out --open
```

**With React.** In a React app, install the library and its graph dependencies:

```bash
npm i glassbrain
```

```tsx
import { GraphCanvas, parseSources } from 'glassbrain';

const model = parseSources([{ origin: 'graph.json', text }]);
<GraphCanvas model={model} />
```

## Docs

- [Writing graphs](docs/guides/README.md) — plan passes, organize branches and write steps in order.
- [CLI reference](docs/cli.md) — open, check, compare and import graphs, or [update an older native graph](docs/cli.md#updating-older-native-graphs).
- [React integration](docs/guide.md) — embed the canvas and configure its views, appearance and editing.
- [Design notes](docs/design.md) — why glassbrain exists and how its layout, transitions and comparisons work.

## Develop

```bash
npm ci
npm run verify
npm run demo:public   # site/index.html and site/compare.html
```

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## License

[MIT](LICENSE)
