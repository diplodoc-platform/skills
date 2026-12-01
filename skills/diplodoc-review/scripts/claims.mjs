#!/usr/bin/env node
import {parseArgs} from 'node:util';
import {loadCorpus} from './corpus.mjs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {compareText, ledgerHash, loadJson, requireValue} from './measure.mjs';
import {sourcePath, validateSnapshot} from './sources.mjs';

export const CURRENT_SCORING = 'DQS';
export function usesClaimRegistry(version) {
    requireValue(['dqs-v2', 'dqs-v3', CURRENT_SCORING].includes(version), 'Unknown scoring version.');
    return version === CURRENT_SCORING;
}

const text = (value) => typeof value === 'string' && value.trim().length > 0;
const fields = ['id', 'statement', 'source', 'fact_id'];

export function claimLocation(source) {
    const match = typeof source === 'string' && /^(.+):([1-9]\d*)(?:-([1-9]\d*))?$/.exec(source);
    requireValue(match, 'Each claim source needs a repository-relative path and positive line range.');
    const start = Number(match[2]);
    const end = Number(match[3] ?? match[2]);
    requireValue(Number.isSafeInteger(start) && Number.isSafeInteger(end) && end >= start,
        'Invalid claim source line range.');
    return {path: sourcePath(match[1]), start, end};
}

function paths(values, label) {
    requireValue(Array.isArray(values), label + ' must be a path array.');
    const result = values.map(sourcePath).sort(compareText);
    requireValue(new Set(result).size === result.length, label + ' contains duplicate paths.');
    return result;
}

function sourceScope(data) {
    const snapshot = data.source_snapshot && validateSnapshot(data.source_snapshot);
    const live = new Map((snapshot?.documentation ?? []).filter(({sha256}) => sha256 !== null)
        .map(({path, sha256}) => [path, sha256]));
    requireValue(snapshot || Array.isArray(data.corpus), 'Claim registration requires the declared text corpus.');
    const corpus = paths(data.corpus ?? [...live.keys()], 'Claim corpus');
    return corpus.map((path) => {
        requireValue(!snapshot || live.has(path), 'Claim corpus source absent from live snapshot: ' + path);
        return {path, sha256: live.get(path) ?? null};
    });
}

function registration(data, definitions) {
    const inventory = data.claim_inventory;
    requireValue(text(data.scope), 'Claim registration requires a nonempty scope.');
    requireValue(inventory && ['complete', 'partial'].includes(inventory.status) && text(inventory.evidence),
        'claim_inventory requires status, reviewed_sources and extraction evidence.');
    const reviewed = paths(inventory.reviewed_sources, 'claim_inventory.reviewed_sources');
    const scope = sourceScope(data);
    const scopePaths = new Set(scope.map(({path}) => path));
    requireValue(reviewed.every((path) => scopePaths.has(path)), 'Reviewed source outside the claim corpus.');
    requireValue(inventory.status !== 'complete' || (scopePaths.size > 0 && reviewed.length === scopePaths.size),
        'Complete claim inventory must cover every reviewed source in the declared corpus.');
    requireValue(Array.isArray(definitions), 'Claim definitions must be an array.');
    const reviewedSet = new Set(reviewed);
    const ids = new Set();
    const occurrences = new Set();
    for (const row of definitions) {
        requireValue(row && Object.keys(row).every((key) => fields.includes(key)),
            'Claim registration accepts definitions before judgments only.');
        requireValue(text(row.id) && text(row.statement) &&
            (row.fact_id === undefined || text(row.fact_id)), 'Invalid claim definition.');
        const location = claimLocation(row.source);
        requireValue(reviewedSet.has(location.path), 'Claim source outside reviewed sources: ' + row.source);
        requireValue(!ids.has(row.id), 'Duplicate claim id: ' + row.id);
        const occurrence = ledgerHash([location, row.statement.trim()]);
        requireValue(!occurrences.has(occurrence), 'Duplicate claim occurrence: ' + row.source);
        ids.add(row.id);
        occurrences.add(occurrence);
    }
    const manifest = {
        version: 1, scope: data.scope, sources: scope,
        claim_inventory: {status: inventory.status, evidence: inventory.evidence, reviewed_sources: reviewed},
        definitions: [...definitions].sort((a, b) => compareText(a.id, b.id)),
    };
    return {version: 1, sha256: ledgerHash(manifest)};
}

export function registerClaims(draft, {root} = {}) {
    const seal = registration(draft, draft.claims);
    const reviewed = draft.claim_inventory.reviewed_sources;
    if (root !== undefined && reviewed.length > 0) {
        const scope = new Map(sourceScope(draft).map(({path, sha256}) => [path, sha256]));
        const lineCounts = new Map();
        for (const file of loadCorpus(root, reviewed)) {
            requireValue(!scope.get(file.path) || file.sha256 === scope.get(file.path),
                'Claim source bytes differ from snapshot: ' + file.path);
            const lineCount = file.text.length === 0 ? 0 :
                file.starts.length - Number(file.text.endsWith('\n'));
            lineCounts.set(file.path, lineCount);
        }
        for (const row of draft.claims) {
            const {path, end} = claimLocation(row.source);
            requireValue(end <= lineCounts.get(path), 'Claim source line range exceeds file: ' + row.source);
        }
    }
    return seal;
}

export function claimDefinition(row) {
    return Object.fromEntries(fields.filter((key) => Object.hasOwn(row, key)).map((key) => [key, row[key]]));
}

export function validateClaims(data) {
    if (['claims', 'claim_inventory', 'claim_registration'].every((key) => data[key] === undefined)) {
        return;
    }
    requireValue(Array.isArray(data.claims), 'A registered claim inventory requires a claims array.');
    const seal = data.claim_registration;
    requireValue(seal?.version === 1 && typeof seal.sha256 === 'string',
        'Missing claim registration. Run claims.mjs register on the unlabeled inventory first.');
    const expected = registration(data, data.claims.map(claimDefinition));
    requireValue(seal.sha256 === expected.sha256, 'Claim registration disagrees with frozen definitions, inventory or sources.');
    const factIds = new Set(data.facts.map(({id}) => id));
    for (const row of data.claims) {
        requireValue(row.fact_id === undefined || factIds.has(row.fact_id), 'Unknown claim fact_id: ' + row.fact_id);
        requireValue(['CORRECT', 'CONTRADICTED', 'AMBIGUOUS', 'UNKNOWN'].includes(row.status),
            'Invalid claim verdict: ' + row.id);
        requireValue(['manual','literal','runtime','schema','test'].includes(row.verification?.kind) &&
            text(row.verification.evidence), 'Claim verification kind and evidence required: ' + row.id);
        requireValue(row.priority === undefined || ['critical','high','medium','low'].includes(row.priority),
            'Invalid claim priority: ' + row.id);
    }
}

export function checkClaimRegistration(data, pin) {
    requireValue(pin?.version === 1 && /^[a-f0-9]{64}$/.test(pin.sha256) &&
        data.claim_registration?.version === pin.version && data.claim_registration.sha256 === pin.sha256,
        'Ledger claim registration disagrees with the separately saved registration.');
}

export function claimPopulation(data, version) {
    if (usesClaimRegistry(version)) {
        return data.claims ?? [];
    }
    return data.facts.filter((row) => ['CORRECT', 'CONTRADICTED'].includes(row.status) ||
        (['UNKNOWN', 'AMBIGUOUS'].includes(row.status) && row.documentation.length > 0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        const {values, positionals} = parseArgs({allowPositionals: true, options: {
            help: {type: 'boolean'}, root: {type: 'string', default: '.'},
        }});
        const [action, file, ...extra] = positionals;
        if (values.help) {
            console.log('Usage: node claims.mjs register draft.json [--root documentation/root]');
        } else {
            requireValue(action === 'register' && file && !extra.length, 'Usage: node claims.mjs register draft.json [--root documentation/root]');
            console.log(JSON.stringify(registerClaims(loadJson(file), {root: values.root}), null, 2));
        }
    } catch (error) {
        console.error(error.message);
        process.exitCode = 2;
    }
}
