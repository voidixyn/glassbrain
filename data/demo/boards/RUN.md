# 4ga Boards

> Using `npx glassbrain`,
>
> perform an organized functional tree analysis of 4ga Boards by product area. Save three passes. Show the independent docs and client inventories together. Merge matching actions and keep their sources. Then link actions to their prerequisites and the objects they affect.

Two independent OpenCode sessions using DeepSeek Flash read the pinned documentation and client source separately. Each returned an inventory of actions, outcomes and source paths. DeepSeek Flash matched their observations by action and evidence. After the first reconciliation session saved its decisions and lost its connection, a fresh session reviewed them using the same prompt. A script assembled the reviewed actions into glassbrain 0.2.0 snapshots. During editorial review we combined alternate entry points for the same action, checked source paths, corrected the list activity citation, and qualified discrepancies against the pinned evidence. A broad source observation can support several distinct actions. A saved sector layout keeps the two source clusters and the merged product areas in consistent positions on replay.

The three-pass run reused the two verified snapshots. A DeepSeek Flash session identified the affected product objects and checked prerequisites against the pinned sources. During review, conditions that applied only to one operation were qualified and unsupported prerequisites were removed. The linked snapshot contains 198 `acts-on` edges and 109 `requires` edges. Existing actions keep their IDs, source citations and positions.

| Snapshot | Contents |
| --- | --- |
| `1-inventories` | Both readings on one canvas, grouped by source. |
| `2-merged` | One map grouped by product area. Matched actions carry evidence from both readings and the original observation IDs. Single-source observations keep their citations. |
| `3-linked` | The merged map plus object and prerequisite nodes. Each semantic edge carries its supporting source URLs. |

The source projects use the [MIT license](LICENSE). [Recorded prompts and replies](../../reading-demo/boards/graph-run.json) identify the original readers, the reconciliation sessions and the new relationship pass.
