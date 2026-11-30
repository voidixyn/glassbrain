# Give each pass a question

For a codebase map, decide which public surfaces matter to the reader. Build a skeleton down to that depth. Use stable IDs from source paths or symbols. Leave the description empty until you have evidence to write it.

Copy the skeleton into the next numbered pass and fill the descriptions from the sources. Diff the two passes. Expect changed nodes. An added, moved or removed node deserves a second look because it changes the agreed coverage.

In a third pass, connect imports, calls and dependencies you can point to. Compare it with the filled pass. Expect added edges and stable node IDs. An unexpected rename may explain a flood of apparent deletions.

Each pass is a complete snapshot. Run `glassbrain lint <pass> --strict` on the one you intend to deliver. Open the parent directory to replay the sequence. Inspect any auto-fix as its own pass, especially new groups.
