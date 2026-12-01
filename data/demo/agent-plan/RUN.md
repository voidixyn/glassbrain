# agent-plan

> Using `npx glassbrain`
>
> I’m designing a shared notes editor. Alice and Bob edit the same note offline, then reconnect one after the other. Write the full sync plan. At each step, show what each device and the server store, how conflicting edits merge, and what each person sees.

> Add one condition. The server saved Alice’s edit, but its acknowledgement was lost, so her device retries. Keep the original plan and revise it to show how duplicate writes are prevented and what Alice sees.

OpenCode ran the task with DeepSeek Flash and glassbrain 0.2.0. Both runs received the follow-up in their original session. The first snapshot and document were preserved alongside the complete revisions.

Saved snapshots: `1-plan`, `2-revised`.

[Recorded prompts and replies](../../reading-demo/agent-plan/graph-run.json)
