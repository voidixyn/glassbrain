# Reconcile independent readings

To map a product against its documentation, give one agent the docs and another the running product or UI source. Let them finish independently. The difference between their inventories can reveal an undocumented action or an obsolete instruction.

For a larger corpus, assign named files or sections and an ID namespace to each reader. Agree on the unit of work first, such as one observable user action per node. Ask each reader to return the source location, a short label and any uncertain claims. Keep a manifest of assigned and returned sections so omissions are visible. For very large graphs, you can subdivide the work as needed and use filename prefixes to group related files.

Merge the inventories in a new pass. Match by action and evidence, choose one stable ID, and keep both source references. Classify an action seen by just one reader as single-source evidence. Call two accounts a conflict only when they predict different outcomes for the same action, role and conditions. Link both passages so a reader can check. Then write the user stories and add supported relationships in separate passes. Diff the merge to account for each removed ID and each new group. The [boards example](https://github.com/voidixyn/glassbrain/blob/main/data/demo/boards/RUN.md) shows separate documentation and client passes followed by a linked comparison.
