import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

import {registerClaims} from './claims.mjs';
import {summarize} from './measure.mjs';
import {checkBaseline, prepareQuality} from './quality.mjs';
import {runRetrieval} from './retrieve.mjs';
import {captureSnapshot} from './sources.mjs';

function fact(id, status, expected = true) {
    return {
        id,
        area: 'Public contract',
        statement: id,
        condition: false,
        status,
        expected,
        product: status === 'UNKNOWN' ? undefined : 'product:1',
        documentation: status === 'CORRECT' ? ['guide:1'] : [],
        verification: {kind: 'manual', evidence: status},
    };
}

function scenario(id, factIds, extras = {}) {
    return {
        id,
        task: id,
        elements: factIds.map((id) => ({id, requirement: id, fact_ids: [id]})),
        ...extras,
    };
}

const route = (id, ...element_ids) => ({id, element_ids});

function report(facts, scenarios) {
    return prepareQuality({
        schema_version: 1,
        scope: 'Reader tasks',
        facts,
        scenarios,
        examples: [],
        links: [],
    }, undefined, 3, 'full', 'dqs-v3');
}

function assertClose(actual, expected) {
    assert.ok(Math.abs(actual - expected) < 1e-10, `expected ${expected}, got ${actual}`);
}

test('charges the existing conservative DA penalty and shows its two components', () => {
    const facts = [
        ...Array.from({length: 6}, (_, i) => fact(`covered-${i}`, 'CORRECT')),
        fact('gap', 'MISSING'),
        ...Array.from({length: 3}, (_, i) => fact(`unclear-${i}`, 'UNKNOWN')),
    ];
    const result = report(facts, [scenario('reader-task', facts.map(({id}) => id))]);
    const {metrics, dqs} = result.assessment;
    const metric = metrics.DA;

    assert.equal(Object.values(metrics).reduce((total, row) => total + row.max_penalty, 0), 100);
    assert.deepEqual(
        [metric.lower_bound, metric.upper_bound, metric.checked, metric.eligible],
        [0.6, 0.9, 7, 10],
    );
    assertClose(metric.penalty, 6);
    assertClose(metric.penalty_breakdown.confirmed_gaps, 1.5);
    assertClose(metric.penalty_breakdown.uncertainty, 4.5);
    assertClose(
        metric.penalty_breakdown.confirmed_gaps + metric.penalty_breakdown.uncertainty,
        metric.penalty,
    );
    assertClose(dqs, 73);
});

const alternativeRouteCases = [
    {
        name: 'one complete route determines the task while route coverage is still partial',
        cliFact: 'CORRECT',
        cliStatus: 'answerable',
        taskStatus: 'answerable',
        da: 1,
        penalty: 0,
        determined: 1,
    },
    {
        name: 'a blocked route leaves the task unknown when another route remains unverified',
        cliFact: 'MISSING',
        cliStatus: 'blocked',
        taskStatus: 'unknown',
        da: 0,
        penalty: 15,
        determined: 0,
    },
];

for (const expected of alternativeRouteCases) {
    test(expected.name, () => {
        const facts = [fact('cli', expected.cliFact), fact('ui', 'UNKNOWN')];
        const routes = [route('command', 'cli'), route('interface', 'ui')];
        const result = report(facts, [scenario('run', ['cli', 'ui'], {routes})]);
        const [task] = result.answerability.scenarios;
        const metric = result.assessment.metrics.DA;

        assert.equal(task.status, expected.taskStatus);
        assert.equal(task.value, expected.da);
        assert.deepEqual(task.routes.map(({status}) => status), [expected.cliStatus, 'unknown']);
        assert.equal(metric.penalty, expected.penalty);
        assert.deepEqual(metric.penalty_breakdown, {
            confirmed_gaps: 0,
            uncertainty: expected.penalty,
        });
        assert.deepEqual([metric.determined_tasks, metric.eligible_tasks], [expected.determined, 1]);
        assert.deepEqual([metric.checked, metric.eligible], [1, 2]);
        assert.equal(result.completion.checks.DA.status, 'partial');
    });
}

test('wholly unknown tasks keep the score and tier null', () => {
    const result = report(
        [fact('elsewhere', 'CORRECT'), fact('ui', 'UNKNOWN')],
        [scenario('run', ['ui'])],
    );
    const metric = result.assessment.metrics.DA;

    assert.equal(result.assessment.metrics.FCR.status, 'measured');
    assert.deepEqual([result.assessment.dqs, result.assessment.tier], [null, null]);
    assert.equal(metric.status, 'not_measured');
    assert.deepEqual([metric.lower_bound, metric.upper_bound], [0, 1]);
    assert.deepEqual([metric.determined_tasks, metric.eligible_tasks], [0, 1]);
    assert.deepEqual(metric.penalty_breakdown, {confirmed_gaps: 0, uncertainty: 15});
});

test('a determined DA cannot supply a missing FCR measurement', () => {
    const result = report(
        [fact('extra', 'CORRECT', false), fact('expected', 'UNKNOWN')],
        [scenario('run', ['extra'])],
    );

    assert.equal(result.assessment.metrics.DA.value, 1);
    assert.equal(result.assessment.metrics.FCR.status, 'not_measured');
    assert.deepEqual([result.assessment.dqs, result.assessment.tier], [null, null]);
});

test('keeps blocked, answerable and unknown tasks equally weighted', () => {
    const result = report(
        [fact('a', 'CORRECT'), fact('b', 'CORRECT'), fact('gap', 'MISSING'), fact('u', 'UNKNOWN')],
        [scenario('api', ['a']), scenario('cli', ['b', 'gap', 'u']), scenario('ui', ['u'])],
    );
    const metric = result.assessment.metrics.DA;

    assert.deepEqual(result.answerability.scenarios.map(({status}) => status), [
        'answerable',
        'blocked',
        'unknown',
    ]);
    assert.deepEqual([metric.determined_tasks, metric.eligible_tasks], [2, 3]);
    assertClose(metric.lower_bound, 4 / 9);
    assertClose(metric.upper_bound, 8 / 9);
    assertClose(metric.penalty_breakdown.confirmed_gaps, 15 / 9);
    assertClose(metric.penalty_breakdown.uncertainty, 60 / 9);
});

test('preserves selected scenario kinds and leaves the scoring of the requirements intact', () => {
    const facts = [fact('published-result', 'CORRECT')];
    const task = scenario('publish', ['published-result']);
    const result = report(facts, [{...task, kind: 'execution'}]);
    const unclassified = report(facts, [task]);

    assert.equal(result.answerability.scenarios[0].kind, 'execution');
    assert.equal(result.assessment.dqs, unclassified.assessment.dqs);
    assert.throws(() => report(facts, [{...task, kind: 'arbitrary'}]), /unknown scenario kind/i);
});

function frozenSearch(t) {
    const root = mkdtempSync(join(tmpdir(), 'diplodoc-review-'));
    t.after(() => rmSync(root, {recursive: true, force: true}));
    const path = 'guide.md';
    writeFileSync(join(root, path), 'The default color is blue.\n');
    writeFileSync(join(root, 'contract.txt'), 'default=blue\n');
    const ledger = {
        schema_version: 1,
        scope: 'Default color',
        corpus: [path],
        source_snapshot: captureSnapshot(
            {documentation: [path], product: ['contract.txt']},
            {documentation: root, product: root},
        ),
        facts: [{
            ...fact('color', 'CORRECT'),
            product: 'contract.txt:1',
            documentation: ['guide.md:1'],
            unit: {subject: 'color', property: 'default', when: {}},
            query: 'What is the default color?',
            gold: [{path, start_line: 1, end_line: 1}],
        }],
        scenarios: [scenario('read-default', ['color'])],
    };
    return {root, path, ledger, options: {tokenizer: 'unicode-words', budgets: [4000]}};
}

test('DQS reads the former baseline label and still guards the measurements', (t) => {
    const {ledger} = frozenSearch(t);
    const result = prepareQuality(ledger);
    assert.equal(result.assessment.scoring_version, 'DQS');
    assert.equal(summarize(ledger).scoring_version, 'DQS');

    const saved = structuredClone(result);
    saved.assessment.scoring_version = 'dqs-v4';
    assert.doesNotThrow(() => checkBaseline(result, saved));
    saved.profile.measurement_hash = 'f'.repeat(64);
    assert.throws(() => checkBaseline(result, saved), /identical sources/i);
    saved.assessment.scoring_version = 'dqs-v3';
    assert.throws(() => checkBaseline(result, saved), /DQS calculation changed/);
});

test('ERR separates confirmed errors from uncertainty under the existing capped penalty', (t) => {
    const {ledger, path, root} = frozenSearch(t);
    function assess(counts, inventory = 'complete') {
        const statuses = Object.entries(counts).flatMap(([status, count]) => Array(count).fill(status));
        const draft = {
            ...ledger,
            claim_inventory: {status: inventory, reviewed_sources: [path], evidence: 'Test census'},
            claims: statuses.map((_, i) => ({id: 'C' + i, source: path + ':1', statement: 'Claim ' + i})),
        };
        return prepareQuality({
            ...draft,
            claim_registration: registerClaims(draft, {root}),
            claims: draft.claims.map((row, i) => ({
                ...row, status: statuses[i], verification: {kind: 'manual', evidence: 'Fixture verdict'},
            })),
        }).assessment.metrics.ERR;
    }

    // One confirmed error and two unresolved claims per twenty occurrences, below the cap.
    const mixed = assess({CORRECT: 17, CONTRADICTED: 1, UNKNOWN: 1, AMBIGUOUS: 1});
    assert.equal(mixed.value, 1 / 18);
    assert.deepEqual([mixed.lower_bound, mixed.upper_bound], [1 / 20, 3 / 20]);
    assertClose(mixed.penalty_breakdown.confirmed_errors, 5);
    assertClose(mixed.penalty_breakdown.uncertainty, 10);
    assertClose(mixed.penalty, 15);

    // Confirmed errors alone reach the cap. The uncertainty still widens the ERR bounds.
    const capped = assess({CORRECT: 2, CONTRADICTED: 1, UNKNOWN: 2});
    assert.deepEqual([capped.lower_bound, capped.upper_bound], [0.2, 0.6]);
    assert.deepEqual(capped.penalty_breakdown, {confirmed_errors: 20, uncertainty: 0});

    const allUnknown = assess({UNKNOWN: 1, AMBIGUOUS: 1});
    assert.deepEqual([allUnknown.value, allUnknown.lower_bound, allUnknown.upper_bound], [null, 0, 1]);
    assert.deepEqual(allUnknown.penalty_breakdown, {confirmed_errors: 0, uncertainty: 20});

    const empty = assess({});
    assert.equal(empty.status, 'not_applicable');
    assert.deepEqual([empty.lower_bound, empty.upper_bound, empty.penalty], [null, null, 0]);

    for (const open of [assess({CONTRADICTED: 1}, 'partial'), prepareQuality(ledger).assessment.metrics.ERR]) {
        assert.deepEqual([open.lower_bound, open.upper_bound, open.penalty_breakdown, open.penalty],
            [null, null, null, 20]);
    }
});

test('guarded replay preserves the applicability of empty example and link inventories', (t) => {
    const {ledger} = frozenSearch(t);
    const legacy = (data) => prepareQuality(data, undefined, 3, 'full', 'dqs-v3');
    const uncollected = legacy(ledger);
    const completeInventory = legacy({...ledger, examples: [], links: []});

    assert.deepEqual([uncollected.assessment.dqs, completeInventory.assessment.dqs], [60, 85]);
    assert.doesNotThrow(() => checkBaseline(completeInventory, completeInventory));
    assert.throws(() => checkBaseline(completeInventory, uncollected), /identical sources/i);
    assert.throws(() => checkBaseline(uncollected, completeInventory), /identical sources/i);
});

test('retrieval detects a changed corpus file after the source snapshot', async (t) => {
    const {root, path, ledger, options} = frozenSearch(t);
    writeFileSync(join(root, path), 'The default color is red.\n');

    await assert.rejects(runRetrieval(root, ledger, options), /different source file: guide.md/i);
});

test('measurement checks the frozen bytes when importing retrieval evidence', async (t) => {
    const {root, ledger, options} = frozenSearch(t);
    const retrieval = await runRetrieval(root, ledger, options);

    assert.equal(summarize(ledger, retrieval).metrics['Recall@4000'].value, 1);
    retrieval.protocol.files[0].sha256 = 'f'.repeat(64);
    assert.throws(() => summarize(ledger, retrieval), /different source file: guide.md/i);
});

test('quality requires the complete file set of a guarded retrieval', async (t) => {
    const {root, ledger, options} = frozenSearch(t);
    const retrieval = await runRetrieval(root, ledger, options);
    const [file] = retrieval.protocol.files;

    for (const files of [undefined, [], [file, file]]) {
        const incomplete = {...retrieval, protocol: {...retrieval.protocol, files}};
        assert.throws(() => prepareQuality(ledger, incomplete), /retrieval file manifest/i);
    }
});
