# ASMR script rights gate

For the ASMR work `bs6aGuhVnXk0`, upstream sheet columns O–T contain rights-clearance metadata. Run the gate against a local sheet export before any automated TTS or render step:

```sh
task asmr:rights-check SHEET_JSON=<local-export.json>
```

The JSON input must contain `workId`, the observed `sheetHttpStatus`, and each of `columns.O` through `columns.T`. Every column entry must have a non-empty `value`, `verified: true`, and an HTTPS `evidence_url`. The gate returns `GO` only when the export was fetched with HTTP 200 and all six fields pass. HTTP 401, missing fields, missing evidence, or any unverified field returns `NO-GO` and a non-zero command status. A stale local export cannot override an HTTP error.

The checker is deterministic and makes no network or LLM calls; it checks a previously obtained export. It does not fetch the sheet or authenticate. Obtain the export through the existing authorized local process and retain the HTTP status alongside it. Do not synthesize missing rights values. Do not begin TTS or rendering for this work until the checker returns `GO`.
