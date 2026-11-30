# D2354 — Compare the same revision-pinned edit across local Agent clients

SMALL evidence update, rows 04, 16 and 22. [#788](https://github.com/barocss/cad/issues/788). Parent `1f34b568bc6309b58dbbd5fed003cfe2343a9a19`. Keep the [prior cost comparison](../agent-edit-cost-2026-11-20/README.md) as a separate baseline. This run adds action and field discovery, a stale revision, an inspected face and decoded image receipt on the same synthetic `agent-edit-stock.bcad`. The 334-byte fixture SHA-256 is `3eaf6d317f9633fad6701d129e6c72fca8e328817a94445b5475a64591eb1e66`.

Both clients use Node 22.19.0 and MCP protocol `2025-06-18` with `barocss-cad-tools-v2`. The first is the repository's JSON-RPC line client connected to the native-file MCP process over stdio. The second is desktop Studio in Chrome 158.0.8127.89 with WebGPU. Its local HTTP POST and SSE service starts the repository's scripted client for each turn. The script uses the current stdio MCP bridge. The scripted client is version `0.0.0 (scripted)` with metered source SHA-256 `43ebf316d4ae16bdd2990b6b064578c71f3cfa02af07712684ca09dd66d2638c`. Both clients send JSON directly. The independent strict check uses the installed Ajv 6.15.0 validator with coercion and field removal disabled.

## Bytes and latency

The direct columns measure UTF-8 JSON-RPC frames including their line delimiters, from request write to complete reply. Studio HTTP counts the POST body and decoded SSE entity, from browser request observation to complete response body. The Studio POST includes conversation turns and the complete document. These times describe separate process and transport boundaries in one local run.

| Operation | Direct stdio bytes sent / received | Direct ms | Studio HTTP bytes sent / received | Studio ms |
| --- | ---: | ---: | ---: | ---: |
| Describe `features.edit` | 124 / 7,705 | 1.31 | 499 / 437 | 533.32 |
| Refuse `h: "12 mm"` | 178 / 146 | 0.70 | 922 / 333 | 276.72 |
| Accept `h: 12` with the current revision | 173 / 2,378 | 7.43 | 1,069 / 1,280 | 354.67 |
| Refuse the old revision | 172 / 346 | 0.14 | 1,551 / 396 | 303.72 |
| Render the recovered part | 106 / 38,178 | 95.03 | 1,695 / 424 | 381.66 |

The original document accounts for 261 bytes of each first edit POST. The stale edit and render POSTs include 591 bytes of document and accepted provenance. Refusal and recovery take two edit round trips and one retry on each path. Together they send 351 bytes and receive 2,524 on direct stdio, compared with 1,991 sent and 1,613 received over Studio HTTP. Open-file context and turn logs differ between the clients.

The two MCP servers return identical lists of 13 tools. The actual list frames on both connections are 59 request bytes and 17,554 response bytes. `describe` inside Studio returns the same 124/7,705 byte frames as direct stdio. Direct initialization sends 169 bytes and returns 186 in 629.46 ms, including server startup. The scripted Studio session performs eight separate initializations. The nested stdio render reply in Studio is 105/38,177 bytes, with the same image as the direct call. Its shorter JSON-RPC ID accounts for one byte on each frame. The scripted provider relays only the text portion in the measured HTTP flow.

## Contract and native evidence

- **PASS.** The grouped `features` schema admits the measured typed patch under its original rules. Closing the root to all undescribed keys refuses `index`, `values` and `expectedRevision`. The strict control uses the actual `describe` action and `query.edit_fields` numeric `h` in mm to specialize this measured edit. It admits the intended patch and refuses the wrong action or index, a string with units, an unknown field, invalid or absent revision syntax and an extra root property. A well-formed old revision passes syntax and both real servers return `EDIT_STALE` with the same current revision.
- **PASS.** Unknown actions and the invalid height preserve the original model and History. The same valid edit changes the 40 × 20 mm plate from 8 to 12 mm. Native volumes are 6,400 and 9,600 mm³. Both paths measure the top face at Z12. Studio creates one accepted prompt entry, restores the original solid with Undo, and keeps the accepted solid through Redo, Save and fresh Open. The original fixture bytes and 1,351 frozen source hashes match after execution.
- **PASS.** Both MCP connections return the identical 1,000 × 1,000 PNG of 27,290 bytes. The test inflates the pixel data and checks six foreground and background points in the front and top views. The PNG SHA-256 is `67f4e6dffdd905ce8c9b334fb8f8439ccb62c4de45182ed88c9d5cc02b8be4d1`.
- **PASS.** The original tool contracts pass 17 Model and 5 Studio MCP tests. The six actual Studio scenes and native checks have no browser errors. No product source changes are needed for this case.

Keep the grouped contract and its action descriptions for these clients. A closed client schema can specialize an admitted action using its current field types, identity and revision. The local strict test covers this one edit. A third-party strict transport must prove its own mapping before use.

**NOT_RUN.** Hosted model choice, third-party SDKs and provider-specific schema mappings, token and cache accounting, repeated latency distribution, other CAD edit families, mobile and release. HTTP headers, TLS, provider traffic and costs are outside the measured entities. Mechanical baseline remains 8/10. Whole CAD completion is unmeasured.

## Checks

Use the original cost drivers and frozen evidence wrappers for the measured stock. The Studio driver uses the existing heavy-job gate and local scripted client. Keep the request and response bytes, raw images, schema checks and desktop receipts outside Git.

```sh
node "$OUT/pinned-edit-cost.mjs" --seed apps/cad-studio/test/fixtures/agent-edit-stock.bcad --output "$MCP_OUT"
bash "$OUT/studio.sh" transport
node "$OUT/compare-evidence.mjs" "$OUT" "$MCP_OUT"
TEST_CONCURRENCY=2 node packages/barocss-cad-model/scripts/test.mjs toolset tool-contract
(cd apps/cad-studio && TEST_CONCURRENCY=2 node scripts/test.mjs tool-contract-mcp toolset-mcp)
git diff --check
```
