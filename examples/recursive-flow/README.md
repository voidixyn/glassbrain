# Recursive Flow

Run `npm run build` and `node examples/recursive-flow/build.mjs` from the repository root. Open the generated HTML files directly.

| Example | What to look for |
| --- | --- |
| `output/flow/flow.html` | Two versions of a publication workflow. The later version adds three release checks and a revision edge back to editing. |
| `output/flow/transformer.html` | Encoder and decoder steps in order, with separate edges for encoder memory, positional inputs and residuals. |
| `output/flow/growth.html` | The review step expands by four levels between versions. Search for `read-1-1-1-1`. |

Write steps as ordered `children` and additional relationships as edges. Set `appearance.defaultView` to `"flow"` in the profile to open in Flow. A React host can pass `defaultView={{ flow: true }}` or control `view.flow`. See [Write steps in order](../../docs/guides/flow.md).
