# Write steps in order

List the steps of a process in the parent's `children` array in the order they happen. A step can have its own ordered `children`. Here, review includes checking the text and then the links, before publishing.

```json
{
  "nodes": [{
    "id": "release", "children": [
      { "id": "draft" },
      { "id": "review", "children": [{ "id": "check-text" }, { "id": "check-links" }] },
      { "id": "publish" }
    ]
  }],
  "edges": []
}
```

Use an edge for an extra relationship, such as a review sending a draft back for revision. To open this example in Flow, set `{ "appearance": { "defaultView": "flow" } }` in `_profile.json`.
