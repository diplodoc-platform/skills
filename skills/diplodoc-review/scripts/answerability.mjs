import {compareText, ledgerHash, requireValue} from './measure.mjs';

const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const byId = (first, second) => compareText(first.id, second.id);

function validateRows(rows, textKey, label) {
    requireValue(Array.isArray(rows) && rows.length > 0, `${label} must be a nonempty array`);

    const known = new Set();

    for (const row of rows) {
        requireValue(nonempty(row?.id), `${label}: id is required`);
        requireValue(nonempty(row[textKey]), `${label}: ${row.id}: ${textKey} is required`);
        requireValue(!known.has(row.id), `${label}: duplicate id ${row.id}`);
        known.add(row.id);
    }
}

function normalizeScenarios(scenarios, facts) {
    validateRows(scenarios, 'task', 'scenarios');

    return scenarios.map(({id, task, elements}) => {
        validateRows(elements, 'requirement', `scenario ${id} elements`);

        const requirements = elements.map(({id: elementId, requirement, fact_ids: ids}) => {
            const label = `scenario ${id}, element ${elementId}`;

            requireValue(Array.isArray(ids) && ids.length > 0, `${label}: fact_ids are required`);
            requireValue(new Set(ids).size === ids.length, `${label}: duplicate fact id`);

            for (const factId of ids) {
                requireValue(facts.has(factId), `${label}: unknown fact ${factId}`);
            }

            return {id: elementId, requirement, fact_ids: [...ids].sort(compareText)};
        });

        return {id, task, elements: requirements.sort(byId)};
    }).sort(byId);
}

function elementStatus(statuses) {
    if (statuses.every((status) => status === 'CORRECT')) {
        return 'ANSWERABLE';
    }

    if (statuses.some((status) => ['AMBIGUOUS', 'MISSING', 'CONTRADICTED'].includes(status))) {
        return statuses.some((status) => ['CORRECT', 'AMBIGUOUS'].includes(status))
            ? 'PARTIAL'
            : 'UNANSWERABLE';
    }

    return 'UNKNOWN';
}

function measureScenario(scenario, facts) {
    const counts = {ANSWERABLE: 0, PARTIAL: 0, UNANSWERABLE: 0, UNKNOWN: 0};
    const elements = scenario.elements.map((element) => {
        const status = elementStatus(element.fact_ids.map((id) => facts.get(id)));
        const unchecked_fact_ids = element.fact_ids.filter((id) => facts.get(id) === 'UNKNOWN');

        counts[status] += 1;

        return {...element, status, unchecked_fact_ids};
    });
    const eligible = elements.length;
    const checked = eligible - counts.UNKNOWN;
    const lower_bound = counts.ANSWERABLE / eligible;

    return {
        ...scenario,
        elements,
        counts,
        eligible,
        checked,
        coverage: checked / eligible,
        value: checked > 0 ? lower_bound : null,
        lower_bound,
        upper_bound: (counts.ANSWERABLE + counts.UNKNOWN) / eligible,
    };
}

export function measureAnswerability(scenarios, facts) {
    if (scenarios === undefined) {
        return undefined;
    }

    const statuses = new Map(facts.map(({id, status}) => [id, status]));
    const definitions = normalizeScenarios(scenarios, statuses);
    const schema_version = 1;

    return {
        schema_version,
        definition_hash: ledgerHash({schema_version, scenarios: definitions}),
        scenarios: definitions.map((scenario) => measureScenario(scenario, statuses)),
    };
}
