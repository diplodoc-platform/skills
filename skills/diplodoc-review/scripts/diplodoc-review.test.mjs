import assert from 'node:assert/strict';
import test from 'node:test';

import {prepareQuality} from './quality.mjs';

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
    });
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
