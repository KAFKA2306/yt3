# Zero-token reference API adapter

`src/io/reference_apis.ts` provides read-only access to the Wave-1 reference endpoints. It uses `fetch` only and makes no LLM calls.

| Adapter key | Endpoint | Notes |
| --- | --- | --- |
| `comfy_registry` | `https://api.comfy.org/nodes` | Registry metadata; check each node's own license before using its code or assets. |
| `openverse` | `https://api.openverse.org/v1/images/` | Requires an item license, creator or attribution text, and HTTPS source URL. `commercialOnly: true` rejects NC, ND, unknown licenses, and incomplete attribution. Accepted items retain attribution and receive `CC` (or `PUBLIC_DOMAIN` for PDM), `CC-BY-SA` when relevant, and accurate attribution required/included tags. |
| `iconify` | `https://api.iconify.design/collections` | Returns per-collection metadata, including licenses; check that metadata before use. |
| `arxiv` | `https://export.arxiv.org/api/query` | Citation lookup. A paper citation does not grant reuse rights to the paper's text, figures, or datasets. |
| `pubchem` | `https://pubchem.ncbi.nlm.nih.gov/rest/pug/` | Public chemical reference; supply a relative `path` for the PUG REST operation. |
| `e_gov` | `https://laws.e-gov.go.jp/` | Japanese primary law reference; supply a relative `path` for the API route. |
| `materials_project` | `https://api.materialsproject.org/materials/summary/` | Requires `MP_API_KEY`; if absent, returns `{ needs_free_key_setup: "MP_API_KEY" }`. `exclude_google_gnome: "true"` filters returned records whose metadata identifies Google or GNoME. |

Example:

```ts
const result = await requestReferenceApi(
  "openverse",
  { q: "rainy street", page_size: "10" },
  { commercialOnly: true },
);
```

Requests use an 8-second timeout, at most two retries after the first attempt, a six-hour disk TTL cache under `data/cache/reference-apis/`, and conditional ETag revalidation. Jikan is explicitly blocked for commercial production due to its terms-of-service risk. Do not treat free endpoint access as a blanket commercial license for returned content.

Provider references: [Openverse API](https://api.openverse.org/v1/), [Iconify API](https://iconify.design/docs/api/), [arXiv API manual](https://info.arxiv.org/help/api/user-manual.html), [PubChem PUG REST](https://pubchem.ncbi.nlm.nih.gov/docs/pug-rest), [e-Gov Law API v2](https://laws.e-gov.go.jp/api/2/swagger-ui/), and [Materials Project API](https://api.materialsproject.org/docs).
