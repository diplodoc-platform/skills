import {compareText, ledgerHash, requireValue} from './measure.mjs';

const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const byId = (first, second) => compareText(first.id, second.id);
const scenarioKinds = new Set(['execution', 'choice', 'diagnosis', 'behavior', 'coordination']);

function validateRows(rows, textKey, label) {
    requireValue(Array.isArray(rows) && rows.length > 0, `${label} must be a nonempty array`);

    const known = new Set();

    for (const row of rows) {
        requireValue(nonempty(row?.id), `${label}: id is required`);
        if (textKey) {
            requireValue(nonempty(row[textKey]), `${label}: ${row.id}: ${textKey} is required`);
        }
        requireValue(!known.has(row.id), `${label}: duplicate id ${row.id}`);
        known.add(row.id);
    }
}

function normalizeRoutes(routes, elements, scenarioId) {
    const label = `scenario ${scenarioId} routes`;
    validateRows(routes, null, label);

    const elementIds = new Set(elements.map(({id}) => id));
    const included = new Set();
    const definitions = routes.map(({id, element_ids: ids}) => {
        const route = `scenario ${scenarioId}, route ${id}`;

        requireValue(Array.isArray(ids) && ids.length > 0, `${route}: element_ids are required`);
        requireValue(new Set(ids).size === ids.length, `${route}: duplicate element id`);

        for (const elementId of ids) {
            requireValue(elementIds.has(elementId), `${route}: unknown element ${elementId}`);
            included.add(elementId);
        }

        return {id, element_ids: [...ids].sort(compareText)};
    });

    requireValue(included.size === elements.length, `${label}: an element is outside every route`);

    return definitions.sort(byId);
}

function scenarioKindFields(id, kind, legacy) {
    if (legacy || kind === undefined) {
        return {};
    }

    requireValue(scenarioKinds.has(kind), `scenario ${id}: unknown scenario kind ${kind}`);

    return {kind};
}

function normalizeScenarios(scenarios, facts, legacy) {
    validateRows(scenarios, 'task', 'scenarios');

    return scenarios.map(({id, task, elements, routes, kind}) => {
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

        return {
            id,
            task,
            elements: requirements.sort(byId),
            ...scenarioKindFields(id, kind, legacy),
            ...(!legacy && routes !== undefined ? {routes: normalizeRoutes(routes, elements, id)} : {}),
        };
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

function summarizeElements(elements) {
    const counts = {ANSWERABLE: 0, PARTIAL: 0, UNANSWERABLE: 0, UNKNOWN: 0};

    for (const {status} of elements) {
        counts[status] += 1;
    }

    const eligible = elements.length;
    const checked = eligible - counts.UNKNOWN;
    const lower_bound = counts.ANSWERABLE / eligible;

    return {
        counts,
        eligible,
        checked,
        coverage: checked / eligible,
        value: checked > 0 ? lower_bound : null,
        lower_bound,
        upper_bound: (counts.ANSWERABLE + counts.UNKNOWN) / eligible,
    };
}

function outcomeForElements(elements) {
    const blocked_element_ids = elements
        .filter(({status}) => ['PARTIAL', 'UNANSWERABLE'].includes(status))
        .map(({id}) => id);
    const unknown_element_ids = elements.filter(({status}) => status === 'UNKNOWN').map(({id}) => id);

    let status = 'answerable';

    if (blocked_element_ids.length > 0) {
        status = 'blocked';
    } else if (unknown_element_ids.length > 0) {
        status = 'unknown';
    }

    return {status, blocked_element_ids, unknown_element_ids};
}

function measureRoutes(scenario) {
    const elements = new Map(scenario.elements.map((element) => [element.id, element]));
    const routes = scenario.routes.map((route) => {
        const requirements = route.element_ids.map((id) => elements.get(id));

        return {...route, ...summarizeElements(requirements), ...outcomeForElements(requirements)};
    });
    let status = 'blocked';

    if (routes.some((route) => route.status === 'answerable')) {
        status = 'answerable';
    } else if (routes.some((route) => route.status === 'unknown')) {
        status = 'unknown';
    }

    const lower_bound = Math.max(...routes.map((route) => route.lower_bound));
    const upper_bound = Math.max(...routes.map((route) => route.upper_bound));
    const blocked_element_ids =
        status === 'blocked'
            ? [...new Set(routes.flatMap((route) => route.blocked_element_ids))].sort(compareText)
            : [];
    const unknown_element_ids = [
        ...new Set(
            routes
                .filter((route) => route.status === 'unknown')
                .flatMap((route) => route.unknown_element_ids),
        ),
    ].sort(compareText);

    return {
        ...scenario,
        routes,
        status,
        blocked_element_ids,
        unknown_element_ids,
        value: scenario.checked > 0 ? lower_bound : null,
        lower_bound,
        upper_bound,
    };
}

function measureScenario(scenario, facts, legacy) {
    const elements = scenario.elements.map((element) => ({
        ...element,
        status: elementStatus(element.fact_ids.map((id) => facts.get(id))),
        unchecked_fact_ids: element.fact_ids.filter((id) => facts.get(id) === 'UNKNOWN'),
    }));
    const result = {...scenario, elements, ...summarizeElements(elements)};

    if (legacy) {
        return result;
    }

    return result.routes ? measureRoutes(result) : {...result, ...outcomeForElements(elements)};
}

function summarizeScenarios(scenarios) {
    const mean = (key) =>
        scenarios.reduce((total, scenario) => total + scenario[key], 0) / scenarios.length;
    const checked = scenarios.reduce((total, scenario) => total + scenario.checked, 0);
    const eligible = scenarios.reduce((total, scenario) => total + scenario.eligible, 0);
    const lower_bound = mean('lower_bound');

    return {
        checked,
        eligible,
        determined_tasks: scenarios.filter(({status}) => status !== 'unknown').length,
        eligible_tasks: scenarios.length,
        coverage: checked / eligible,
        value: checked > 0 ? lower_bound : null,
        lower_bound,
        upper_bound: mean('upper_bound'),
    };
}

export function measureAnswerability(scenarios, facts, {legacy = false} = {}) {
    if (scenarios === undefined) {
        return undefined;
    }

    const statuses = new Map(facts.map(({id, status}) => [id, status]));
    const definitions = normalizeScenarios(scenarios, statuses, legacy);
    const schema_version = legacy ? 1 : 2;
    const results = definitions.map((scenario) => measureScenario(scenario, statuses, legacy));

    return {
        schema_version,
        definition_hash: ledgerHash({schema_version, scenarios: definitions}),
        scenarios: results,
        ...(legacy ? {} : {summary: summarizeScenarios(results)}),
    };
}
