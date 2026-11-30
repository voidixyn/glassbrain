# Reading demo recordings

Each graph was authored from one user message in a fresh OpenCode session with DeepSeek Flash. Each of the three reading examples pairs it with a second session that wrote Markdown. The task after the format prefix is identical. Both bubbles show the actual submitted task and the recorded final answer. The graph runs used a locally installed glassbrain `0.2.0-alpha.18`.

- **agent-plan** · [Graph](<agent-plan/graph-run.json>) · [Markdown](<agent-plan/markdown-run.json>)
- **flask** · [Graph](<flask/graph-run.json>) · [Markdown](<flask/markdown-run.json>)
- **how-agents-work** · [Graph](<how-agents-work/graph-run.json>) · [Markdown](<how-agents-work/markdown-run.json>)
- **boards** · [Graph](<boards/graph-run.json>)
- **citations** · [Graph](<citations/graph-run.json>)
- **agent-stack** · [Graph](<agent-stack/graph-run.json>)

## Readable information

OFF counts the rendered Markdown document, including headings, tables, link captions and code. ON projects the selected graph pass into English Markdown and applies the same word counter. The projection includes node names, kinds and readable fields. It writes one sentence per parent–child link, one per adjacent pair of ordered siblings, and one per directed semantic edge with its endpoints and relation. Unordered groups have no sequence sentences. Repeated node names include their IDs so references stay unambiguous.

Both counts use runs of letters or numbers, allowing internal apostrophes, underscores and hyphens. Markdown syntax, link destinations and viewer controls are excluded.
