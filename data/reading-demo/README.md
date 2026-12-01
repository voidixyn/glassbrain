# Reading demo recordings

Four examples pair an independently authored Markdown document with a graph made using glassbrain 0.2.0. Both sessions received the same English task and inputs. Each run record lists the model, session, prompts and replies. The offline notes case includes the original and revised Markdown documents alongside the two graph snapshots.

| Case | Graph run | Markdown run |
|---|---|---|
| flask | [Graph](flask/graph-run.json) | [Markdown](flask/markdown-run.json) |
| karamazov | [Graph](karamazov/graph-run.json) | [Markdown](karamazov/markdown-run.json) |
| agent-stack | [Graph](agent-stack/graph-run.json) | [Markdown](agent-stack/markdown-run.json) |
| agent-plan | [Graph](agent-plan/graph-run.json) | [Markdown](agent-plan/markdown-run.json) |

[Boards graph run](boards/graph-run.json) records the reconciliation prompt and the independent documentation and client readings used in the full demo.

## Readable information

OFF counts the rendered Markdown document, including headings, tables, link captions and code. ON projects the selected graph pass into English Markdown and applies the same word counter. The projection includes node names, kinds and readable fields. It writes one sentence per parent–child link, one per adjacent pair of ordered siblings, and one per directed semantic edge with its endpoints and relation. Unordered groups have no sequence sentences. Repeated node names include their IDs so references stay unambiguous.

Both counts use runs of letters or numbers, allowing internal apostrophes, underscores and hyphens. Markdown syntax, link destinations and viewer controls are excluded.
