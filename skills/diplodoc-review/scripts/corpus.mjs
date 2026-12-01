import {createHash} from 'node:crypto';
import {readFileSync, realpathSync} from 'node:fs';
import {isAbsolute, relative, resolve, sep} from 'node:path';
import {compareText, requireValue} from './measure.mjs';

export function loadCorpus(root, paths) {
    requireValue(
        Array.isArray(paths) && paths.length > 0,
        'Provide a nonempty explicit corpus path list',
    );

    const base = realpathSync(root);
    const seen = new Set();

    return [...paths].sort(compareText).map((path) => {
        requireValue(
            typeof path === 'string' &&
                path &&
                !isAbsolute(path) &&
                !path.includes('\\') &&
                !path.split('/').includes('..'),
            `Invalid corpus path: ${path}`,
        );

        const absolute = realpathSync(resolve(base, path));

        requireValue(
            !isAbsolute(relative(base, absolute)) && relative(base, absolute) !== '..' &&
                !relative(base, absolute).startsWith('..' + sep),
            `Corpus path leaves root: ${path}`,
        );
        requireValue(!seen.has(absolute), `Duplicate corpus path: ${path}`);
        seen.add(absolute);

        const raw = readFileSync(absolute);
        const text = raw.toString('utf8').replace(/\r\n?/g, '\n');
        const points = Array.from(text);
        const starts = [0];

        for (let index = 0; index < points.length; index++) {
            if (points[index] === '\n') {
                starts.push(index + 1);
            }
        }

        return {path, text, points, starts, sha256: createHash('sha256').update(raw).digest('hex')};
    });
}
