# Scenario answerability (DA)

Use DA to measure whether a reader can get the information required to complete
a task. FCR measures coverage of the scoped public product facts. A documented
option may count for FCR while the reader still lacks a prerequisite, a
destructive side effect, or a way to verify the result.

## Define the task before looking for defects

1. State the audience, starting conditions, desired result, document corpus and
   product version. Use the user's scenario list when provided.
2. List the minimum independently checkable requirements for each task.
   Consider what the reader must know before acting, how to act, which side
   effects or exceptions matter, and how to verify the result. Freeze the list
   before looking at findings. Keep IDs and granularity stable across runs.
3. Link each requirement to the independently verified ledger facts needed to
   answer it. A requirement can depend on several facts, and the same fact may
   serve multiple tasks. Use product sources to establish the answer and the
   declared document corpus to establish what the reader can learn. Record
   positive results and unknowns alongside defects.
4. Choose evidence that distinguishes plausible interpretations. For instance,
   to check the scope of `yfm init --force`, trace what happens to an unrelated
   `keep.txt` already in the output directory. A successful initialization
   alone cannot tell whether that file survived. If a probe is necessary, use a
   disposable fixture and assert the behavior itself.

A question about the current value in a reader's environment is different from a
question about how to determine it. When the task needs the procedure, verify
whether the docs explain the procedure and the interpretation of its result.
When it needs the actual state and that state cannot be observed, record an
`UNKNOWN` fact with `expected: false`, an empty `documentation` array, and the
reason in `verification.evidence`. A missing required procedure can still be a
defect. Include live state only when the task explicitly depends on it.

## Ledger and replay

Add an optional `scenarios` array to the audit ledger. In short reviews the
same task and evidence rules work without a numeric score or a ledger.

```json
{
  "scenarios": [
    {
      "id": "safe-init",
      "task": "Preview project creation and choose a safe output directory",
      "elements": [
        {
          "id": "dry-run",
          "requirement": "Identify the preview command and know whether it writes files",
          "fact_ids": ["F01", "F02"]
        },
        {
          "id": "existing-files",
          "requirement": "Know whether --force removes unrelated files",
          "fact_ids": ["F03"]
        }
      ]
    }
  ]
}
```

Every scenario and requirement has at least one entry beneath it. Scenario IDs
are unique across the ledger, and requirement IDs are unique within each
scenario. Each `fact_ids` entry refers to an existing fact, with no repeats in
one requirement. Keep scenarios and validated observations in the audit ledger.
Continue to use `doc-review.yaml` for known findings. On replay reuse unaffected
facts, including clean checks. When dependencies change, recheck the affected
facts and recalculate every scenario that uses them. Changing the saved
scenario inventory requires explicit recalibration.

## Read the result

`quality.mjs` emits `answerability` when `scenarios` is present. Scoring uses
the existing fact statuses:

| Requirement status | Rule |
| --- | --- |
| `ANSWERABLE` | All linked facts are `CORRECT`. |
| `PARTIAL` | A linked fact blocks a full answer, and at least one linked fact is `CORRECT` or `AMBIGUOUS`. |
| `UNANSWERABLE` | A linked fact blocks a full answer, and none supplies a correct or partial answer. |
| `UNKNOWN` | At least one linked fact is `UNKNOWN`, and none establishes a blocker. |

A blocker here is a fact labeled `MISSING`, `CONTRADICTED` or `AMBIGUOUS`.
`unchecked_fact_ids` lists outstanding evidence even when a confirmed blocker
already determines the requirement's status.

For each task report fully answerable requirements divided by all registered
requirements and the coverage (`checked / eligible`). Here `checked` counts
requirements whose status could be determined. When all requirements are
unknown, the DA value is null. When some are unknown, the DA value is the lower
bound and the upper bound also counts unknown requirements as potentially
answerable. The bounds apply to the frozen sample and express unresolved
evidence. DSQ and its existing measurements retain their own denominators.
