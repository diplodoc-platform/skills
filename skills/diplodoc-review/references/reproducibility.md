# Reproducible project audits

Use one accepted registry in `.diplodoc-review/` for the product and declared
scope. Its size follows the product; percentages and weights stay proportional.
Independent first-time model judgments can differ. Exact replay requires this
shared registry, not a new sample or new semantic labels on every invocation.

## Units and verdicts

Each fact has `unit: {subject, property, when: {}}`. Use the public API/config
identity for `subject`, one independently falsifiable property, and the actual
predicate for a conditional case. Duplicate tuples are rejected. `condition`
must equal whether `when` is nonempty; the reviewer cannot choose it separately.

- `lint.enabled / default / {}` and `lint.enabled / result /
  {"cli.--no-lint": true}` are two units; only the second contributes to CCR.
- A complete enumeration is one set, not one unit per value. Minimum, maximum
  and default are separate properties. An alias or translation is not a new
  fact. Different predicates or observable results are separate cases.
- CORRECT requires the declared property under its exact conditions. MISSING
  requires a recorded search. CONTRADICTED needs an opposing normative claim
  about the same product/interface/version; AMBIGUOUS is not a confirmed error.
- EPR uses a fixed executable snippet plus its expected outcome. Reuse grouped
  translations. Apply the documented setup/context; unavailable dependencies or
  credentials are NOT_TESTABLE, not FAIL. A deliberately invalid example passes
  if it produces the documented rejection. Exit=0 alone is insufficient.
- For LHR-S quote the link's governing promise and inspect its target. A link
  labelled "configuration file" can promise the file's identity/location, not
  details of every setting mentioned nearby. "Details of parameter X" requires
  those details. Generic topic overlap cannot satisfy a specific detail promise.
  Keep an unclear promise unknown; do not invent a requirement or a success.

The helper validates structure and consistency; it does not prove semantic truth.
If new evidence contradicts an accepted verdict on unchanged inputs, preserve
the old artifact and explicitly recalibrate with the correction and its evidence.

### Claim occurrence identity

Keep `claims-draft.json` and `claims-registration.json` alongside the ledger.
Register before product verification using the two-stage workflow in
[quantitative-audit.md](quantitative-audit.md#register-and-verify-documentation-claims).
The guarded quality CLI compares the ledger against the separate
`.diplodoc-review/claims-registration.json` when present. For another location,
pass `--claim-registration path/to/seal.json` to quality or measure. A caller
that stores a trusted digest in its run manifest can use
`checkClaimRegistration(ledger, savedSeal)` before scoring.
The SHA-256 seal binds canonical scope, selected source paths and snapshot
hashes, the inventory declaration and each ID, proposition, source range and
optional fact link. Reordering rows preserves the seal. A seal checks equality
with the saved draft; the independently retained run log establishes chronology.

Guarded claim checks take their origin from their source document. The default
verification dependencies are that document and all product/external inputs.
Declare additional relevant inputs in `dependencies`, following the source
manifest rules below. A source change requires registering the corresponding
new draft before labeling. In a protected comparison every registered claim ID, source range,
statement and fact link stays fixed, even when a document changes elsewhere.
Explicit recalibration is required to add/delete an occurrence, revise its
definition or change the coverage declaration. Preserve the earlier census
and report additions/removals when comparing those editions.
A product change can justify a new verdict for the same registered occurrence.

## Known findings

At the root of the documentation being audited, look for the optional
`doc-review.yaml`. Use it in both review modes. Read the matching scope first
and recheck the saved source locations and expected behavior before searching
for the same problem again. A missing file, another scope or an unsupported
schema leaves the regular audit available. Preserve any file you cannot use.

Use this structure with stable finding IDs and current evidence:

```yaml
schema_version: 1
scope:
  product: Example CLI
  interface: Build settings
  lang: ru
  audience: human
findings:
  - id: build-default-format
    status: open
    documentation:
      - build/settings.md#format
    product:
      - src/build/defaults.ts:20
    check: Compare the documented default with a build without --output-format.
    expected: HTML output.
    observed: The documentation says Markdown is the default.
    checked_against:
      documentation: docs-revision
      product: cli-revision
```

- `open` means current evidence confirms the defect. `resolved` requires
  current evidence that the defect is gone. Use `unverified` if the current
  source or behavior cannot be established. If a location moved, check the
  relevant topic before judging the finding.
- Keep locations relative to their respective roots. Use the document section
  or a line reference. Either source array may be empty where appropriate.
  Record actual revision identifiers in `checked_against`, or null when unknown.
  Treat the saved check as a description to validate against current sources.
- When updating the matching file, keep existing IDs, replace rechecked rows
  with current observations, and add newly confirmed problems. Retain resolved
  rows so later runs can recognize regressions. Leave unchecked rows as they were.
  Continue any discovery and measurement required by the requested audit.
- Verify that the publication pipeline excludes this file, especially if it
  copies raw sources or additional assets. When exclusion is established and
  local writes are allowed, update the matching file at the end of the audit
  or create it if there are confirmed findings. Keep the file outside the
  audited corpus and source manifest. The measurement ledger and its evidence
  rules govern measured verdicts.

## Source manifests and dependencies

Create a fixed `sources.json` from the audited corpus and relevant product
sources/configuration/lockfiles. It contains repository-relative path arrays:

```json
{
  "documentation": ["docs/guide.md", "docs/.yfm"],
  "product": ["src/config.ts", "package.json"],
  "external": [],
  "environment": {"cli": "5.67.2", "tokenizer": "js-tiktoken-1.0.21"}
}
```

Include all retrieval files and renderer/publication inputs. `external` can
contain frozen response fixtures when external targets affect the audit. Record
real version/capability tokens, never prose, timestamps, report paths or random
generated IDs. The helper records actual Node and SHA-256 bytes, sorts paths,
rejects traversal/symlink escapes and represents deleted declared files by null.
Preserve source selectors; extending scope is an explicit recalibration.

Facts/examples/links may declare `dependencies` with the same three namespaces.
`["*"]` means the complete namespace. Missing dependencies conservatively mean
the whole snapshot; an explicitly empty dependency set is rejected. References
must exist in the manifest. A file path alone is not a claim of a complete closure:
include imported behavior, configuration and the scope of any corpus search.
MISSING and assertions relying on absence of any opposing claim need the whole
search scope, not just citations. Inspect changed files for newly relevant claims;
expanding an existing check's dependency graph requires explicit recalibration.

Examples/links also require `origin`, the namespaced source inputs that determine
their presence/definition: source pages and relevant publication configuration.
Include all grouped snippet pages; a link target belongs in dependencies, not
in origin unless it is also a source. Origin is automatically included in inputs.
Changing a target permits rechecking relevance, not deleting an unchanged link.

Before retrieval, capture the actual inputs into a working ledger:

```sh
node /path/to/diplodoc-review/scripts/sources.mjs .diplodoc-review/ledger.json \
  --manifest .diplodoc-review/sources.json --root . \
  > .diplodoc-review/ledger.next.json
```

Accept this working copy as ledger.json, then run retrieval and quality. A separate
`--product-root` or `--external-root` may locate inputs outside the documentation
workspace; absolute locations do not enter identity. JSON inputs still stay in cwd.

## Acceptance and updates

`quality.mjs` checks the accepted `.diplodoc-review/quality.json` by default.
Unchanged inputs preserve definitions, statuses, applicability, gold and bindings.
Advice/evidence wording can change. Rebuilding identical source HTML or rewriting
diagnostic `revisions` does not change identity. Baseline checks compare per-check
dependencies; editing one source does not unlock unrelated verdicts. Dependencies
and origin themselves remain fixed until explicit recalibration.

Changed source permits updating its derived observations and gold coordinates;
only changed origin permits adding/removing examples or link occurrences. A fact's
product definition requires changed product inputs. Queries and required unit
membership remain fixed. BM25 retrieval is recomputed globally when its corpus
changes; changing rankings does not authorize changing unrelated semantic labels.

Keep the accepted ledger/quality together and write quality.next.json before
replacement. `--recalibrate` is for an explained new registry/scope or corrected
evidence; it never bypasses input validation. Do not use it to silence a replay error.
The guard also freezes the DQS calculation and scenario inventory. Explicitly
recalibrate before accepting a change to either.
New audits report DQS. Preserve historical ledgers and ratings. To repeat a
historical fact-based calculation, use its recorded identifier, for example
`quality.mjs ledger.json --replay --scoring-version dqs-v3` (or `dqs-v2`),
adding the archived retrieval input when present. Replay is arithmetic-only
and marked `guarded:false`. For the legacy measurement table use
`measure.mjs ledger.json --scoring-version dqs-v3`. A historical profile
cannot be promoted through the new-audit CLI. To migrate, retain the old
artifacts, capture sources, register an independent claim census, verify it,
then explicitly accept the new profile with `--recalibrate`. Preserve queries,
units and observations with unchanged evidence. Document the changed ERR
population before comparing scores across profiles. Full mode requires a
protected source snapshot.
