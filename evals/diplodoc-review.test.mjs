import assert from 'node:assert/strict';
import test from 'node:test';
import {prepareQuality, checkBaseline} from '../skills/diplodoc-review/scripts/quality.mjs';

const fact = (id, status, expected = true) => ({
    id,
    area: 'public contract',
    statement: id,
    condition: false,
    status,
    expected,
    unit: {subject: id, property: 'documented outcome', when: {}},
    product: status === 'UNKNOWN' ? undefined : 'product:1',
    documentation: ['CORRECT', 'AMBIGUOUS', 'CONTRADICTED'].includes(status) ? ['docs:1'] : [],
    verification: {kind: 'manual', evidence: status},
});
const ledger = {
    schema_version: 1,
    scope: 'API, CLI and user-facing tasks',
    facts: [fact('a', 'CORRECT'), fact('b', 'CORRECT'), fact('c', 'MISSING'), fact('u', 'UNKNOWN')],
    examples: [],
    links: [],
};
const element = (id) => ({id, requirement: id, fact_ids: [id]});
const task = (id, ids) => ({id, task: id, elements: ids.map(element)});
const route = (id, ...element_ids) => ({id, element_ids});
const quality = (scenarios) => prepareQuality({...ledger, scenarios});
const legacy = (scenarios) => prepareQuality({...ledger, scenarios}, undefined, 3, 'full', 'dqs-v2');

test('uses the proposed DSQ weights and macro-averages tasks with unequal size', () => {
    const report = quality([task('api', ['a']), task('ui', ['b', 'c', 'u'])]);
    const da = report.assessment.metrics.DA;
    assert.equal(report.assessment.scoring_version, 'dqs-v3');
    assert.deepEqual(Object.fromEntries(
        Object.entries(report.assessment.metrics).map(([id, row]) => [id, row.max_penalty]),
    ), {FCR: 15, ERR: 20, CCR: 10, 'Recall@4000': 10, TTC: 5, EPR: 10, 'LHR-T': 5, 'LHR-S': 10, DA: 15});
    assert.equal(da.value, (1 + 1 / 3) / 2);
    assert.equal(da.upper_bound, (1 + 2 / 3) / 2);
    assert.ok(Math.abs(da.penalty - 5) < 1e-10);
    assert.deepEqual(report.completion.checks.DA, {
        checked: 3,
        eligible: 4,
        status: 'partial',
        reason: report.measurements.DA.explanation,
    });
    assert.equal(report.assessment.metrics.EPR.penalty, 0);
});

test('withholds v3 score and tier when DA is unmeasured, but keeps facts and audit progress', () => {
    for (const scenarios of [undefined, [task('api', ['u'])]]) {
        const report = quality(scenarios);
        assert.equal(report.assessment.metrics.DA.status, 'not_measured');
        assert.equal(report.assessment.dqs, null);
        assert.equal(report.assessment.tier, null);
        assert.equal(report.assessment.metrics.FCR.status, 'measured');
        assert.equal(report.completion.checks.DA.status, 'not_run');
    }
    const withoutFcr = prepareQuality({
        ...ledger,
        facts: [fact('a', 'CORRECT', false), fact('u', 'UNKNOWN')],
        scenarios: [task('api', ['a'])],
    });
    assert.equal(withoutFcr.assessment.metrics.DA.value, 1);
    assert.equal(withoutFcr.assessment.dqs, null);
});

test('charges the full DA penalty for a verified zero without withholding the score', () => {
    const report = quality([task('blocked', ['c'])]);

    assert.equal(report.assessment.metrics.DA.status, 'measured');
    assert.equal(report.assessment.metrics.DA.value, 0);
    assert.equal(report.assessment.metrics.DA.penalty, 15);
    assert.notEqual(report.assessment.dqs, null);
});

test('scores every task even if one is completely unknown', () => {
    const report = quality([task('api', ['a']), task('ui', ['u'])]);
    assert.equal(report.assessment.metrics.DA.value, 0.5);
    assert.equal(report.assessment.metrics.DA.upper_bound, 1);
    assert.equal(report.assessment.metrics.DA.penalty, 7.5);
});

test('accepts a complete alternative and distinguishes blocked from unknown routes', () => {
    const alternatives = (routeA, routeB) => ({
        ...task('choose-and-act', ['a', 'b', 'c', 'u']),
        routes: [route('cli', ...routeA), route('ui', ...routeB)],
        elements: [...new Set([...routeA, ...routeB])].map(element),
    });
    const good = quality([alternatives(['a', 'b'], ['a', 'c'])]).answerability.scenarios[0];
    assert.equal(good.status, 'answerable');
    assert.equal(good.value, 1);
    assert.deepEqual(good.routes.find(({id}) => id === 'ui').blocked_element_ids, ['c']);

    const mixed = quality([alternatives(['a', 'c'], ['b', 'u'])]).answerability.scenarios[0];
    assert.equal(mixed.status, 'unknown');
    assert.equal(mixed.lower_bound, 0.5);
    assert.equal(mixed.upper_bound, 1);
    assert.deepEqual(mixed.routes.find(({id}) => id === 'ui').unknown_element_ids, ['u']);

    const blocked = quality([alternatives(['a', 'c'], ['b', 'c', 'u'])]).answerability.scenarios[0];
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.value, 0.5);
    assert.deepEqual(blocked.blocked_element_ids, ['c']);
    assert.equal(quality([task('single', ['a', 'b', 'c'])]).answerability.scenarios[0].status, 'blocked');
});

test('rejects invalid or incomplete route inventories and freezes routes independent of ordering', () => {
    const scenario = task('one', ['a', 'b']);
    const routes = [route('second', 'b'), route('first', 'b', 'a')];
    const hash = (routes) => quality([{...scenario, routes}]).profile.scenario_hash;
    assert.equal(hash(routes), hash([route('first', 'a', 'b'), route('second', 'b')]));
    assert.notEqual(hash(routes), hash([route('first', 'a'), route('second', 'b')]));
    assert.throws(() => hash([]), /routes/);
    assert.throws(() => hash([route('one', 'a'), route('one', 'b')]), /duplicate id/);
    assert.throws(() => hash([route('one', 'a', 'a')]), /duplicate element/);
    assert.throws(() => hash([route('one', 'a', 'missing')]), /unknown element/);
    assert.throws(() => hash([route('one', 'a')]), /outside every route/);
});

test('preserves the v2 score and legacy answerability shape on explicit replay', () => {
    const report = legacy([task('api', ['a', 'u'])]);
    assert.equal(report.assessment.scoring_version, 'dqs-v2');
    assert.equal(report.assessment.metrics.FCR.max_penalty, 20);
    assert.equal(report.assessment.metrics.DA, undefined);
    assert.equal(report.answerability.schema_version, 1);
    assert.equal(report.answerability.summary, undefined);
    assert.equal(report.answerability.scenarios[0].status, undefined);
});

test('short mode provides the scenario diagnosis without scoring', () => {
    const report = prepareQuality(
        {...ledger, scenarios: [task('short', ['a', 'c'])]},
        undefined,
        3,
        'short',
    );
    assert.equal(report.assessment, null);
    assert.equal(report.completion.status, 'short');
    assert.equal(report.answerability.scenarios[0].status, 'blocked');
});

test('honors evidence-backed DA blockers and rejects unknown scoring versions', () => {
    const report = prepareQuality({
        ...ledger,
        scenarios: [task('unverified', ['u'])],
        audit: {blockers: {DA: {reason: 'No product contract', evidence: 'Product snapshot unavailable'}}},
    });
    assert.equal(report.completion.checks.DA.status, 'blocked');
    assert.throws(() => prepareQuality(ledger, undefined, 3, 'full', 'incorrect'), /scoring version/i);
});

test('protects the frozen v3 scope and accepts unchanged replay of measured scenarios', () => {
    const data = {
        ...ledger,
        source_snapshot: {
            version: 1,
            product: [{path: 'contract.json', sha256: 'a'.repeat(64)}],
            documentation: [{path: 'guide.md', sha256: 'b'.repeat(64)}],
        },
    };
    const scenarios = [{
        ...task('choose-and-act', ['a', 'b', 'c']),
        routes: [route('cli', 'a', 'b'), route('ui', 'a', 'c')],
    }];
    const before = prepareQuality(data, undefined, 3, 'full', 'dqs-v2');
    const first = prepareQuality({...data, scenarios});
    const next = prepareQuality({...data, scenarios});
    const differentRoutes = [{
        ...scenarios[0],
        routes: [route('cli', 'a', 'b', 'c'), route('ui', 'a', 'c')],
    }];

    assert.doesNotThrow(() => checkBaseline(next, first));
    assert.throws(() => checkBaseline(next, before), /DSQ scoring version changed/);
    assert.throws(() => checkBaseline(next, prepareQuality(data)), /Scenario inventory changed/);
    assert.throws(
        () => checkBaseline(prepareQuality({...data, scenarios: differentRoutes}), first),
        /Scenario inventory changed/,
    );
});

test('applies the same rules to API, library and UI task fixtures', () => {
    const scenarios = [
        task('api-report', ['a']),
        task('fit-library-model', ['a', 'b']),
        task('edit-web-route', ['b']),
    ];
    const original = quality(scenarios);
    assert.equal(original.assessment.metrics.DA.value, 1);

    const facts = ledger.facts.map((row) =>
        row.id === 'b' ? fact('b', 'MISSING') : row,
    );
    const edited = prepareQuality({...ledger, facts, scenarios});

    assert.equal(edited.assessment.metrics.DA.value, 0.5);
    assert.equal(edited.assessment.metrics.DA.penalty, 7.5);
    assert.deepEqual(edited.answerability.scenarios.map(({status}) => status), [
        'answerable',
        'blocked',
        'blocked',
    ]);
});
