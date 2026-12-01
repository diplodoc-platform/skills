# Scenario answerability (DA)

DA measures whether documentation supplies the information needed for a
specific reader task. DA gives each registered task equal weight
and contributes up to 15 points of penalty. FCR measures coverage of the
scoped public product facts.

## Define the task before looking for defects

1. State the audience, starting conditions, desired result, document corpus and
   product version. Use the user's scenario list when provided. Derive tasks
   from the audience's goals and independently scoped product capabilities.
   Apply the same rules to an API request, a library call, a CLI procedure
   or a sequence of actions in a user interface.
2. List the minimum independently checkable requirements for each task.
   Consider what the reader must know before acting, how to act, which side
   effects or exceptions matter, and how to verify the result. Freeze the list
   before looking at findings. Keep IDs and granularity stable across runs.
3. Link each requirement to the independently verified ledger facts needed to
   answer it. A requirement can depend on several facts, and the same fact may
   serve multiple tasks. Use product sources to establish the answer and the
   declared document corpus to establish what the reader can learn. Use a
   schema for the contract it defines, a test or execution for behavior, or a
   recorded UI check for the specified platform and conditions. Record
   positive results and unknowns alongside defects.
4. Choose evidence that distinguishes plausible interpretations. For instance,
   to check the scope of `yfm init --force`, trace what happens to an unrelated
   `keep.txt` already in the output directory. A successful initialization
   alone cannot tell whether that file survived. If a probe is necessary, use a
   disposable fixture and assert the behavior itself.

A question about the current value in a reader's environment is different from a
question about how to determine it. When the task needs the procedure, verify
whether the docs explain the procedure and the interpretation of its result.
When only the reader's live value or permissions are unavailable, record the
external constraint separately and score the documented procedure for the
declared audience. A missing required procedure or prerequisite can still
block the task. If the necessary product rule or procedure cannot be verified,
use `UNKNOWN` and cite the missing evidence. Establish applicability when
defining the scope, before checking for defects.

## Select tasks across the audited functionality

Identify the capabilities relevant to the declared audience and scope. Use
product contracts, observed behavior and known reader goals to choose tasks.
Consider these kinds when building the inventory:

| Kind | Reader goal |
| --- | --- |
| `execution` | Complete an operation and verify its result |
| `choice` | Select a valid method under stated conditions |
| `diagnosis` | Identify the cause of a symptom or the next diagnostic check |
| `behavior` | Predict what the product does in a stated situation |
| `coordination` | Determine which roles, prerequisites or approvals a task requires |

Select applicable kinds and explain which capabilities the chosen tasks cover
and which remain outside the audit. Record this rationale in the ledger's
`explanation`. Choose the number of tasks to fit the scope. Freeze the choice
before labeling and reuse the inventory for comparisons.

## Ledger and replay

Register the `scenarios` array in the audit ledger to calculate DSQ.
In short reviews the same task and evidence rules work without a numeric
score or a ledger.

```json
{
  "scenarios": [
    {
      "id": "safe-init",
      "kind": "execution",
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

Without `routes`, all elements of the task form one required route. For
interchangeable methods, add `routes` to that scenario, for example:

```json
"routes": [
  {"id": "cli", "element_ids": ["access", "cli-command", "cli-result"]},
  {"id": "ui", "element_ids": ["access", "ui-action", "ui-result"]}
]
```

Include shared requirements in each route that needs them. Use unique route
IDs and nonempty lists of existing element IDs. Every scenario element belongs
to at least one route. Freeze all applicable routes before checking the
documentation.

Record the primary `kind` of each newly registered task. The field describes
the task and does not change its weight. Saved scenarios can omit the field.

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

For each route, its lower bound is fully answerable requirements divided by
all its requirements. Its upper bound also includes its unknown requirements.
For an alternative task, take the best lower and best upper bound across
whole routes. For the DA used in DSQ, take the unweighted mean of the task
bounds. A wholly unknown task contributes the interval `[0, 1]` to the mean.
The DA value is null when no requirement across the registered tasks has been
checked. Otherwise the DSQ uses the lower bound.

A task is `answerable` if one complete route is confirmed. It is `blocked`
if each route has a confirmed gap, or `unknown` if a remaining route depends
on unknown requirements. Show blocking elements for failed routes and the
evidence still needed for unknown routes. For coverage, count every unique
element once per task, including elements shared among routes. The coverage
denominator describes the audit inventory, while the bounds describe the
best available route for each task.

Report the two counts independently. `determined_tasks / eligible_tasks`
counts tasks with a confirmed answerable or blocked outcome. `checked /
eligible` counts requirements with a determined result across all registered
routes. A confirmed route can make a task answerable and give DA 100% while
another registered route still needs checks. The audit completion reflects
that outstanding work.
