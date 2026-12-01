#!/usr/bin/env node
import {createHash} from 'node:crypto';
import {readFileSync, realpathSync, statSync} from 'node:fs';
import {isAbsolute, relative, resolve, sep} from 'node:path';
import {isDeepStrictEqual, parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';

import {checkClaimRegistration, claimPopulation, CURRENT_SCORING, usesClaimRegistry, validateClaims} from './claims.mjs';

const STATUSES = ['CORRECT', 'MISSING', 'CONTRADICTED', 'AMBIGUOUS', 'UNKNOWN'];
const KINDS = ['literal', 'schema', 'test', 'runtime', 'manual'];
const PRIORITIES = ['critical', 'high', 'medium', 'low'];

export const requireValue = (condition, message) => {
    if (!condition) {
        throw new Error(message);
    }
};

const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;

const priorityRank = (finding) => {
    const rank = PRIORITIES.indexOf(finding.priority ?? 'medium');

    requireValue(rank >= 0, `Unknown finding priority: ${finding.priority}`);

    return rank;
};

const prioritize = (findings) => {
    for (const finding of findings) {
        priorityRank(finding);
    }

    return [...findings].sort((a, b) => priorityRank(a) - priorityRank(b));
};

export function ledgerHash(data) {
    const canonical = (value) =>
        Array.isArray(value)
            ? value.map(canonical)
            : value && typeof value === 'object'
              ? Object.fromEntries(
                    Object.keys(value)
                        .sort()
                        .map((key) => [key, canonical(value[key])]),
                )
              : value;

    return createHash('sha256')
        .update(JSON.stringify(canonical(data)))
        .digest('hex');
}

export const roundScore = (score) => Number(score.toFixed(2));

export function compareText(first, second) {
    if (first === second) {
        return 0;
    }

    return first < second ? -1 : 1;
}

export function searchHash(data) {
    return ledgerHash({
        revisions: data.source_snapshot
            ? {
                  documentation: [...data.source_snapshot.documentation].sort((a, b) =>
                      compareText(a.path, b.path),
                  ),
                  environment: data.source_snapshot.environment,
              }
            : (data.revisions ?? {}),
        corpus: [...(data.corpus ?? [])].sort(),
        facts: data.facts
            .filter((row) => ['CORRECT', 'CONTRADICTED'].includes(row.status))
            .map(({id, query, gold}) => ({id, query, gold}))
            .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    });
}

export function ratio(numerator, denominator) {
    return {
        value: denominator ? numerator / denominator : null,
        numerator,
        denominator,
        status: denominator ? 'measured' : 'not_measured',
    };
}

export function retrievalSummary(results, budgets) {
    const recall = (subset) =>
        Object.fromEntries(
            budgets.map((budget) => [
                String(budget),
                ratio(
                    subset.filter((row) => row.ttc !== null && row.ttc <= budget).length,
                    subset.length,
                ),
            ]),
        );

    const correct = results.filter((row) => row.status === 'CORRECT');
    const found = correct
        .flatMap((row) => (row.ttc === null ? [] : [row.ttc]))
        .sort((a, b) => a - b);

    const quantile = (p) => (found.length ? found[Math.ceil(p * found.length) - 1] : null);

    const median = found.length
        ? (found[Math.floor((found.length - 1) / 2)] + found[Math.floor(found.length / 2)]) / 2
        : null;

    return {
        metrics: Object.fromEntries(
            Object.entries(recall(results)).map(([budget, metric]) => [`Recall@${budget}`, metric]),
        ),
        correct_only_recall: recall(correct),
        ttc: {
            eligible: correct.length,
            found: found.length,
            censored: correct.length - found.length,
            budget: budgets.at(-1),
            median_found: median,
            p10_found: quantile(0.1),
            p25_found: quantile(0.25),
            p75_found: quantile(0.75),
            p90_found: quantile(0.9),
            min_found: found.at(0) ?? null,
            max_found: found.at(-1) ?? null,
            interpretation:
                'Conditional distribution among found correct facts; censored cases have no substituted cost',
        },
    };
}

export function validateRetrievalFiles(data, files) {
    if (!data.source_snapshot) {
        return;
    }

    const remaining = new Set(data.corpus);
    const documents = new Map(
        (data.source_snapshot.documentation ?? []).map(({path, sha256}) => [path, sha256]),
    );
    requireValue(remaining.size > 0 && Array.isArray(files), 'Missing retrieval file manifest');

    for (const {path, sha256} of files) {
        requireValue(
            remaining.delete(path),
            `Unexpected or duplicate retrieval file manifest entry: ${path}`,
        );
        requireValue(
            typeof sha256 === 'string' && documents.get(path) === sha256,
            `Retrieval uses a different source file: ${path}`,
        );
    }

    requireValue(
        remaining.size === 0,
        `Retrieval file manifest omits: ${[...remaining].join(', ')}`,
    );
}

function validateRetrieval(data, retrieval) {
    validateRetrievalFiles(data, retrieval.protocol?.files);
    const budgets = retrieval.protocol?.budgets;

    requireValue(
        Array.isArray(budgets) &&
            budgets.length &&
            budgets.every(
                (value, index) =>
                    Number.isSafeInteger(value) &&
                    value > 0 &&
                    (!index || value > budgets[index - 1]),
            ),
        'Invalid retrieval budgets',
    );
    uniqueRows(retrieval.results, 'retrieval results');

    const eligible = new Map(
        data.facts
            .filter((row) => ['CORRECT', 'CONTRADICTED'].includes(row.status))
            .map((row) => [row.id, row]),
    );

    requireValue(
        retrieval.results.length === eligible.size,
        'Retrieval results do not cover the eligible fact IDs',
    );

    for (const row of retrieval.results) {
        const fact = eligible.get(row.id);

        requireValue(
            fact && ['CORRECT', 'CONTRADICTED'].includes(row.status) && row.query === fact.query,
            `Retrieval fact mismatch: ${row.id}`,
        );
        requireValue(
            row.ttc === null ||
                (Number.isSafeInteger(row.ttc) && row.ttc > 0 && row.ttc <= budgets.at(-1)),
            `Invalid TTC: ${row.id}`,
        );
        requireValue(
            row.censored === (row.ttc === null) &&
                (row.ttc === null
                    ? row.rank === null
                    : Number.isSafeInteger(row.rank) && row.rank > 0),
            `Invalid retrieval censoring/rank: ${row.id}`,
        );
    }

    const expected = retrievalSummary(retrieval.results, budgets);

    for (const key of ['metrics', 'correct_only_recall', 'ttc']) {
        requireValue(
            isDeepStrictEqual(retrieval[key], expected[key]),
            `Retrieval ${key} disagrees with its raw observations`,
        );
    }
}

function uniqueRows(rows, label) {
    requireValue(Array.isArray(rows), `${label} must be an array`);

    const seen = new Set();

    for (const row of rows) {
        requireValue(row && nonempty(row.id), `${label}: every row needs an id`);
        requireValue(!seen.has(row.id), `${label}: duplicate id ${row.id}`);
        seen.add(row.id);
    }
}

function validateSemanticLink(row) {
    const semantic = row.semantic;

    requireValue(
        ['RELEVANT', 'IRRELEVANT', 'UNKNOWN', 'NOT_APPLICABLE'].includes(semantic?.status),
        `link ${row.id}: invalid semantic status`,
    );

    if (['RELEVANT', 'IRRELEVANT'].includes(semantic.status)) {
        requireValue(
            row.status === 'VALID',
            `link ${row.id}: semantic labels need an accessible VALID target`,
        );
        requireValue(
            nonempty(row.source) && nonempty(row.target) && nonempty(row.promise),
            `link ${row.id}: semantic labels need source, target and promise`,
        );
        requireValue(
            nonempty(semantic.evidence),
            `link ${row.id}: semantic target evidence is required`,
        );

        return;
    }

    requireValue(
        nonempty(semantic.reason),
        `link ${row.id}: semantic exclusion reason is required`,
    );
}

function validateExampleAssertions(row, tested) {
    const label = `example ${row.id}`;

    requireValue(tested, `${label}: only tested examples can have assertions`);
    uniqueRows(row.assertions, `${label} assertions`);
    requireValue(row.assertions.length > 0, `${label}: assertions must be nonempty`);

    const failed = [];

    for (const assertion of row.assertions) {
        requireValue(
            Object.hasOwn(assertion, 'expected') && Object.hasOwn(assertion, 'observed'),
            `${label} assertion ${assertion.id}: expected and observed are required`,
        );

        if (!isDeepStrictEqual(assertion.expected, assertion.observed)) {
            failed.push(assertion.id);
        }
    }

    const status = failed.length > 0 ? 'FAIL' : 'PASS';
    const details = failed.length > 0 ? ` (${failed.join(', ')})` : '';

    requireValue(row.status === status, `${label}: assertions require ${status}${details}`);
}

function validateObservations(rows, name, known, measured) {
    uniqueRows(rows, name);

    for (const row of rows) {
        requireValue(known.includes(row.status), `${name} ${row.id}: unknown status`);
        requireValue(
            nonempty(measured.includes(row.status) ? row.evidence : row.reason),
            `${name} ${row.id}: evidence or exclusion reason is required`,
        );

        if (name === 'examples' && row.assertions !== undefined) {
            validateExampleAssertions(row, measured.includes(row.status));
        }

        if (name === 'links' && row.semantic !== undefined) {
            validateSemanticLink(row);
        }
    }
}

export function normalizedUnit(row) {
    const unit = row.unit;

    requireValue(
        unit &&
            nonempty(unit.subject) &&
            nonempty(unit.property) &&
            unit.subject === unit.subject.trim() &&
            unit.property === unit.property.trim() &&
            unit.when &&
            typeof unit.when === 'object' &&
            !Array.isArray(unit.when) &&
            Object.keys(unit).every(
                (key) => key === 'subject' || key === 'property' || key === 'when',
            ),
        `fact ${row.id}: unit requires subject, property and when object`,
    );
    requireValue(
        row.condition === Object.keys(unit.when).length > 0,
        `fact ${row.id}: condition must match unit.when`,
    );

    return ledgerHash(unit);
}

export function validateLedger(data) {
    requireValue(data?.schema_version === 1, 'schema_version must be 1');
    requireValue(nonempty(data.scope), 'scope must describe the inspected sample');
    uniqueRows(data.facts, 'facts');

    const units = new Set();

    for (const row of data.facts) {
        const name = `fact ${row.id}`;

        requireValue(STATUSES.includes(row.status), `${name}: unknown status`);
        requireValue(
            row.priority === undefined || PRIORITIES.includes(row.priority),
            `${name}: priority must be critical, high, medium or low`,
        );
        requireValue(
            nonempty(row.statement) && nonempty(row.area),
            `${name}: statement and area are required`,
        );
        requireValue(typeof row.condition === 'boolean', `${name}: condition must be boolean`);

        if (row.unit !== undefined) {
            const key = normalizedUnit(row);

            requireValue(!units.has(key), `${name}: duplicate normalized unit`);
            units.add(key);
        }

        requireValue(
            row.expected === undefined || typeof row.expected === 'boolean',
            `${name}: expected must be boolean`,
        );
        requireValue(
            KINDS.includes(row.verification?.kind) && nonempty(row.verification?.evidence),
            `${name}: verification kind and evidence are required`,
        );

        if (row.status !== 'UNKNOWN') {
            requireValue(nonempty(row.product), `${name}: product source is required`);
        }

        requireValue(
            Array.isArray(row.documentation) && row.documentation.every(nonempty),
            `${name}: documentation must be an array of locations`,
        );

        if (['CORRECT', 'CONTRADICTED', 'AMBIGUOUS'].includes(row.status)) {
            requireValue(
                row.documentation.length > 0,
                `${name}: documented claims need a location`,
            );
        }
    }

    for (const [name, known, measured] of [
        ['examples', ['PASS', 'FAIL', 'NOT_TESTABLE', 'NOT_TESTED'], ['PASS', 'FAIL']],
        ['links', ['VALID', 'BROKEN', 'UNCHECKED', 'RESTRICTED'], ['VALID', 'BROKEN']],
    ]) {
        validateObservations(data[name] ?? [], name, known, measured);
    }

    return data;
}

export function loadJson(path) {
    const root = realpathSync(process.cwd());
    const absolute = realpathSync(resolve(root, path));
    const local = relative(root, absolute);

    if (isAbsolute(local) || local === '..' || local.startsWith(`..${sep}`)) {
        throw new Error('JSON inputs must stay within the current working directory');
    }

    requireValue(statSync(absolute).isFile(), 'JSON input must be a regular file');

    return JSON.parse(readFileSync(absolute, 'utf8'));
}

export function loadLedger(path) {
    return validateLedger(loadJson(path));
}

function summarizeClaimErrors(data, scoringVersion, current) {
    if (current) {
        validateClaims(data);
    }

    const claims = claimPopulation(data, scoringVersion);
    const documented = claims.filter((row) => ['CORRECT', 'CONTRADICTED'].includes(row.status));
    const contradicted = documented.filter((row) => row.status === 'CONTRADICTED').length;
    const errorRate = ratio(contradicted, documented.length);
    const inventoryStatus = data.claim_inventory?.status ?? 'missing';
    const coverage = {
        inventory_status: inventoryStatus,
        checked: documented.length,
        registered: claims.length,
        eligible: inventoryStatus === 'complete' ? claims.length : null,
        unresolved_registered: claims.length - documented.length,
    };

    if (current) {
        const {eligible, unresolved_registered} = coverage;
        Object.assign(errorRate, coverage, {
            lower_bound: eligible > 0 ? contradicted / eligible : null,
            upper_bound: eligible > 0 ? (contradicted + unresolved_registered) / eligible : null,
        });
        if (eligible === 0) {
            errorRate.status = 'not_applicable';
        }
    }

    return {errorRate, coverage};
}

export function summarize(input, retrieval, scoringVersion = CURRENT_SCORING) {
    const data = validateLedger(input);
    const hash = ledgerHash(data);

    if (retrieval) {
        requireValue(
            retrieval.search_sha256
                ? retrieval.search_sha256 === searchHash(data)
                : retrieval.ledger_sha256 === hash ||
                  (data.scenarios !== undefined &&
                      retrieval.ledger_sha256 === ledgerHash({...data, scenarios: undefined})),
            'Retrieval evidence belongs to a different ledger/search input; rerun search after query, gold or corpus changes',
        );
    }

    const verified = data.facts.filter((row) => row.status !== 'UNKNOWN');
    const expected = verified.filter((row) => row.expected !== false);
    const current = usesClaimRegistry(scoringVersion);
    const {errorRate, coverage: claimCoverage} = summarizeClaimErrors(data, scoringVersion, current);
    const conditions = expected.filter((row) => row.condition);
    const counts = Object.fromEntries(
        STATUSES.map((status) => [
            status,
            data.facts.filter((row) => row.status === status).length,
        ]),
    );
    const annotationKinds = Object.fromEntries(
        KINDS.map((kind) => [
            kind,
            data.facts.filter((row) => row.verification.kind === kind).length,
        ]),
    );
    const examples = data.examples ?? [];
    const links = data.links ?? [];
    const tested = examples.filter((row) => ['PASS', 'FAIL'].includes(row.status));
    const checked = links.filter((row) => ['VALID', 'BROKEN'].includes(row.status));
    const semantic = links.filter((row) =>
        ['RELEVANT', 'IRRELEVANT'].includes(row.semantic?.status),
    );
    const metrics = {
        FCR: ratio(expected.filter((row) => row.status === 'CORRECT').length, expected.length),
        ERR: errorRate,
        CCR: ratio(conditions.filter((row) => row.status === 'CORRECT').length, conditions.length),
        EPR: ratio(tested.filter((row) => row.status === 'PASS').length, tested.length),
        LHR: ratio(checked.filter((row) => row.status === 'VALID').length, checked.length),
        'LHR-T': ratio(checked.filter((row) => row.status === 'VALID').length, checked.length),
        'LHR-S': ratio(
            semantic.filter((row) => row.semantic.status === 'RELEVANT').length,
            semantic.length,
        ),
    };

    if (retrieval) {
        requireValue(
            retrieval.metrics && retrieval.ttc && retrieval.protocol,
            'Incomplete retrieval evidence',
        );

        validateRetrieval(data, retrieval);
        Object.assign(metrics, retrieval.metrics);

        const statuses = new Map(data.facts.map((row) => [row.id, row.status]));

        retrieval = {
            ...retrieval,
            ...retrievalSummary(
                retrieval.results.map((row) => ({...row, status: statuses.get(row.id)})),
                retrieval.protocol.budgets,
            ),
        };
    }

    const groups = new Map();

    const findings = current ? findingRows(data) : data.facts;
    for (const row of findings.filter((row) =>
        ['CONTRADICTED', 'MISSING', 'AMBIGUOUS'].includes(row.status) || row.unresolved_claim,
    )) {
        const key = row.problem_id || row.id;

        if (!groups.has(key) || priorityRank(row) < priorityRank(groups.get(key))) {
            groups.set(key, {
                id: key,
                priority: row.priority ?? 'medium',
                status: row.status,
                statement: row.statement,
                product: row.product,
                documentation: row.documentation,
                recommendation: row.recommendation,
            });
        }
    }

    return {
        schema_version: 1,
        ledger_sha256: hash,
        scope: data.scope,
        revisions: data.revisions ?? {},
        ...(current ? {scoring_version: scoringVersion} : {}),
        unit: current ? 'Normalized public facts for FCR/CCR; registered documentation claim occurrences for ERR'
            : 'Normalized public facts; additional documented claims can set expected=false',
        metrics,
        counts,
        annotation_kinds: annotationKinds,
        coverage: {
            ...(current ? {claims: claimCoverage} : {}),
            examples: {checked: tested.length, discovered: examples.length},
            links: {checked: checked.length, discovered: links.length},
            semantic_links: {
                checked: semantic.length,
                discovered: links.filter((row) => row.semantic?.status !== 'NOT_APPLICABLE').length,
            },
        },
        retrieval: retrieval
            ? {
                  protocol: retrieval.protocol,
                  correct_only_recall: retrieval.correct_only_recall,
                  ttc: retrieval.ttc,
              }
            : null,
        findings: prioritize([...groups.values()]),
        limitation:
            'Arithmetic is deterministic given supplied annotations. This script does not establish their truth, necessity, completeness, or causal effect on agents.',
    };
}

function findingRows(data) {
    return [...data.facts, ...(data.claims ?? []).map((row) => ({
        ...row,
        id: 'claim:' + row.id,
        unresolved_claim: row.status === 'UNKNOWN',
        documentation: [row.source],
        product: row.verification.evidence,
    }))];
}

const escapeCell = (value) =>
    String(value ?? '')
        .replaceAll('|', '\\|')
        .replace(/\s+/g, ' ')
        .trim();

export function renderMarkdown(result, maxFindings = 5) {
    requireValue(
        Number.isInteger(maxFindings) && maxFindings >= 0,
        'max-findings must be a nonnegative integer',
    );

    const lines = [
        '# Documentation audit',
        '',
        `Scope: ${escapeCell(result.scope)}`,
        '',
        '| Metric | Result | Basis |',
        '| --- | --- | --- |',
    ];
    const recallNames = Object.keys(result.metrics)
        .filter((name) => name.startsWith('Recall@'))
        .sort((a, b) => Number(a.slice(7)) - Number(b.slice(7)));

    for (const name of [
        'FCR',
        'ERR',
        'CCR',
        ...(recallNames.length ? recallNames : ['Recall@2000', 'Recall@4000', 'Recall@8000']),
        'TTC',
        'EPR',
        'LHR-T',
        'LHR-S',
    ]) {
        if (name === 'TTC') {
            const ttc = result.retrieval?.ttc;

            lines.push(
                `| TTC | ${ttc?.median_found == null ? 'N/A' : ttc.median_found} | ${ttc ? `Median among ${ttc.found} found; ${ttc.censored} censored at ${ttc.budget}; ${escapeCell(result.retrieval.protocol.tokenizer)}` : 'Retrieval not measured'} |`,
            );
            continue;
        }

        const metric = result.metrics[name];

        lines.push(
            `| ${name} | ${metric?.value == null ? 'N/A' : `${(100 * metric.value).toFixed(2)}%`} | ${metric ? `${metric.numerator}/${metric.denominator}` : 'Retrieval not measured'} |`,
        );

        if (name.startsWith('Recall@')) {
            const correct = result.retrieval?.correct_only_recall?.[name.slice(7)];

            if (correct) {
                lines.push(
                    `| Correct-only ${name} | ${correct.value == null ? 'N/A' : `${(100 * correct.value).toFixed(2)}%`} | ${correct.numerator}/${correct.denominator} |`,
                );
            }
        }
    }

    lines.push(
        '',
        `Execution coverage: ${result.coverage.examples.checked}/${result.coverage.examples.discovered} examples; technical-link coverage: ${result.coverage.links.checked}/${result.coverage.links.discovered}; semantic-link coverage: ${result.coverage.semantic_links.checked}/${result.coverage.semantic_links.discovered} applicable occurrences. Ambiguous: ${result.counts.AMBIGUOUS}; unknown: ${result.counts.UNKNOWN}.`,
    );

    if (result.coverage.claims) {
        const {inventory_status, checked, registered, eligible, unresolved_registered} = result.coverage.claims;
        lines.push('', `ERR claim inventory: ${inventory_status}. Verified ${checked}/${registered} registered occurrences; unresolved: ${unresolved_registered}; total eligible: ${eligible ?? 'unknown'}.`);
        const {lower_bound, upper_bound} = result.metrics.ERR;
        if (eligible === null) {
            lines.push('Full-population ERR bounds are unavailable because the total eligible population is unknown.');
        } else if (eligible === 0) {
            lines.push('Full-population ERR bounds are inapplicable because the complete inventory contains no eligible claims.');
        } else {
            lines.push(`Full-population ERR bounds: [${(100 * lower_bound).toFixed(2)}%, ${(100 * upper_bound).toFixed(2)}%].`);
        }
    }

    const selected = prioritize(result.findings).slice(0, maxFindings);

    if (selected.length) {
        lines.push('', `Findings shown: ${selected.length}/${result.findings.length}.`);

        for (const item of selected) {
            lines.push(
                '',
                `- **${escapeCell(item.id)} (${item.priority ?? 'medium'}; ${item.status})**: ${escapeCell(item.statement)} Sources: ${escapeCell(item.documentation.join(', ') || 'coverage gap')}; ${escapeCell(item.product)}.${item.recommendation ? ` ${escapeCell(item.recommendation)}` : ''}`,
            );
        }
    }

    lines.push('', result.limitation);

    return lines.join('\n') + '\n';
}

export function renderReport(data, retrieval, maxFindings = 5, scoringVersion = CURRENT_SCORING) {
    const result = summarize(data, retrieval, scoringVersion);
    const compact = renderMarkdown(result, 0).trimEnd().split('\n');
    const metrics = compact.slice(
        compact.findIndex((line) => line.startsWith('| Metric')),
        -2,
    );
    const lines = [
        '# Documentation audit',
        '',
        '## 1. Scope',
        '',
        data.scope,
        '',
        `Revisions: ${JSON.stringify(result.revisions)}. Ledger SHA-256: ${result.ledger_sha256}.`,
        '',
        '## 2. Metrics',
        '',
        ...metrics,
        '',
        '## 3. Functional areas',
        '',
        '| Area | Correct | Missing | Contradicted | Ambiguous | Unknown |',
        '| --- | --- | --- | --- | --- | --- |',
    ];

    for (const area of [...new Set(data.facts.map((row) => row.area))].sort()) {
        lines.push(
            `| ${escapeCell(area)} | ${STATUSES.map((status) => data.facts.filter((row) => row.area === area && row.status === status).length).join(' | ')} |`,
        );
    }

    lines.push(
        '',
        '## 4. Problems',
        '',
        `Showing ${Math.min(maxFindings, result.findings.length)}/${result.findings.length} groups; the appendix retains every fact and observation.`,
    );

    for (const item of result.findings.slice(0, maxFindings)) {
        const rows = usesClaimRegistry(scoringVersion) ? findingRows(data) : data.facts;
        const members = rows.filter((row) => (row.problem_id || row.id) === item.id);

        lines.push(
            '',
            `- **${escapeCell(item.id)} (${item.priority}; ${item.status})**: ${escapeCell(item.statement)}`,
        );

        for (const row of members) {
            lines.push(
                `  - ${escapeCell(row.id)}: ${escapeCell(row.documentation.join(', ') || 'coverage gap')}; ${escapeCell(row.product)}. ${escapeCell(row.verification.kind)}: ${escapeCell(row.verification.evidence)}${row.recommendation ? ` Correction: ${escapeCell(row.recommendation)}` : ''}`,
            );
        }
    }

    lines.push(
        '',
        '## 5. Method',
        '',
        ...(usesClaimRegistry(scoringVersion) ? ['Observed ERR counts contradicted / verified registered claim occurrences. For a complete nonempty inventory, the lower and upper ERR bounds count none or all of the unresolved occurrences (UNKNOWN and AMBIGUOUS) as errors and divide by all eligible occurrences.'] : ['Legacy ERR counts contradicted / (correct + contradicted) fact rows.']),
        'FCR = correct expected / verified expected; CCR = correct expected conditions / verified expected conditions. UNKNOWN is excluded; AMBIGUOUS reduces coverage. EPR = passed / tested examples; LHR-T = valid / technically checked link occurrences; LHR-S = relevant / semantically checked applicable occurrences. Semantic labels require the source promise and target evidence. Exclusions remain in the coverage counts.',
        '',
        retrieval
            ? `Retrieval protocol: ${JSON.stringify(retrieval.protocol)}. TTC percentiles: ${JSON.stringify(result.retrieval.ttc)}.`
            : 'Recall and TTC were not measured.',
        '',
        `The appendix is a machine-readable replay input. Save the ledger and retrieval objects and run measure.mjs ledger.json --scoring-version ${scoringVersion} --format report, adding --retrieval retrieval.json for recorded search. Rechecking observations requires the recorded revisions and product checks.`,
        '',
        '## 6. Conclusions',
        '',
        `${result.counts.CONTRADICTED} contradicted, ${result.counts.MISSING} missing, ${result.counts.AMBIGUOUS} ambiguous and ${result.counts.UNKNOWN} unknown facts in the selected sample. These rates do not establish agent comprehension or whole-product quality.`,
        '',
        result.limitation,
        '',
        '## Replay appendix',
        '',
        '```json',
        JSON.stringify({ledger: data, retrieval: retrieval ?? null}),
        '```',
    );

    return lines.join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        const {values, positionals} = parseArgs({
            allowPositionals: true,
            options: {
                help: {type: 'boolean'},
                retrieval: {type: 'string'},
                format: {type: 'string', default: 'json'},
                'max-findings': {type: 'string', default: '5'},
                'scoring-version': {type: 'string', default: CURRENT_SCORING},
                'claim-registration': {type: 'string'},
            },
        });

        if (values.help) {
            console.log(
                'Usage: node measure.mjs ledger.json [--retrieval retrieval.json] [--format json|markdown|report] [--max-findings 5] [--claim-registration seal.json] [--scoring-version DQS|dqs-v3|dqs-v2]',
            );
        } else {
            requireValue(positionals.length === 1, 'Provide one ledger.json path; see --help');
            requireValue(
                ['json', 'markdown', 'report'].includes(values.format),
                'format must be json, markdown or report',
            );

            const data = loadLedger(positionals[0]);
            const retrieval = values.retrieval ? loadJson(values.retrieval) : undefined;
            const version = values['scoring-version'];
            if (values['claim-registration']) {
                requireValue(usesClaimRegistry(version), 'External claim registration requires DQS.');
                checkClaimRegistration(data, loadJson(values['claim-registration']));
            }
            const result = summarize(data, retrieval, version);

            process.stdout.write(
                values.format === 'report'
                    ? renderReport(data, retrieval, Number(values['max-findings']), version)
                    : values.format === 'markdown'
                      ? renderMarkdown(result, Number(values['max-findings']))
                      : JSON.stringify(result, null, 2) + '\n',
            );
        }
    } catch (error) {
        console.error(error.message);
        process.exitCode = 2;
    }
}
