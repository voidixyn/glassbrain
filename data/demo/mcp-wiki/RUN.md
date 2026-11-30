# mcp-wiki

An LLM wiki on the Model Context Protocol, the way an agent keeps one for itself: a folder of markdown notes with frontmatter and `[[wikilinks]]`. It ships as plain markdown and imports with `npx glassbrain convert data/demo/mcp-wiki/notes out/wiki --open`: folders become structure, wikilinks become edges.

## Prompt

> Research the Model Context Protocol and keep what you learn as an LLM wiki, the way you would maintain one for yourself: one markdown note per concept, YAML frontmatter with `type:` (concept, spec, server, client, tool, issue…) and `title:`, [[wikilinks]] between notes, folders by topic, an index note. Use web search; cite sources at the bottom of each note. 30–60 notes.

## Source and import

Claude Code (Sonnet 5.5) produced the original notes on 2026-10-26. Each note links its sources. To convert the preserved wiki, run `npx glassbrain convert data/demo/mcp-wiki/notes out/wiki`, then `npx glassbrain lint out/wiki`.
