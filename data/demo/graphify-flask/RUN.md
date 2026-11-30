# graphify-flask

[Graphify](https://github.com/Graphify-Labs/graphify)'s own output for the [Flask](https://github.com/pallets/flask)
repository (BSD-3-Clause), shipped exactly as Graphify wrote it (`graphify-out/graph.json`) and imported with `convert`. Graphify's
file and symbol containment becomes the structure, and its relations become edges.

## How it was made

```bash
git clone https://github.com/pallets/flask
cd flask
git checkout d086db8
graphify update .                                          # graphifyy 0.9.96: code-only re-extraction, no LLM
```

No LLM, no tokens: Graphify's code extraction is tree-sitter AST. Result: 2,342 nodes, 3,754 edges, 211 communities over
the whole repository (source, tests, docs examples). Compare with the [`flask`](../flask/RUN.md) dataset, made by an agent
with the [staged-writing guide](../../../docs/guides/passes.md).

Starting with 0.2.0-alpha.15, the adapter preserves a second containment claim as an `also_contains` edge with `originalKind: "contains"`. Import the dataset and open its generated viewer from the repository root:

```bash
npx glassbrain@0.2.0-alpha.15 convert data/demo/graphify-flask/graphify-out converted --open
```
