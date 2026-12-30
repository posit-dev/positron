/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

import { expect } from 'chai';
import * as sinon from 'sinon';
import {
    CONDA_LOOKUP_TTL_MS,
    CondaChannels,
    condaPackageExists,
    parseCondaChannels,
    resetCondaLookupCacheForTests,
} from '../../client/positron/packages/condaPackageLookup';

suite('parseCondaChannels', () => {
    test('maps public channel URLs to unique owners in channel order, with their platforms', () => {
        expect(
            parseCondaChannels([
                'https://repo.anaconda.com/pkgs/main/osx-arm64',
                'https://repo.anaconda.com/pkgs/main/noarch',
                'https://repo.anaconda.com/pkgs/r/noarch',
                'https://conda.anaconda.org/conda-forge/osx-arm64',
                'https://conda.anaconda.org/conda-forge/noarch',
            ]),
        ).to.deep.equal({
            owners: ['main', 'r', 'conda-forge'],
            subdirs: ['osx-arm64', 'noarch'],
            hasUnsupported: false,
        });
    });

    [
        'https://conda.anaconda.org/t/<TOKEN>/priv/noarch',
        'https://user:pw@conda.anaconda.org/priv/noarch',
        'https://conda.anaconda.org/myorg/label/dev/noarch',
        'https://artifactory.example.com/conda/noarch',
        'https://repo.anaconda.com/pkgs/pro/noarch',
        'file:///tmp/chan/noarch',
        'not a url',
    ].forEach((url) =>
        test(`treats ${url} as unsupported`, () => {
            expect(parseCondaChannels([url])).to.deep.equal({ owners: [], subdirs: [], hasUnsupported: true });
        }),
    );
});

suite('condaPackageExists', () => {
    const API = 'https://api.anaconda.org';
    const subdirs = ['win-64', 'noarch'];
    const forge: CondaChannels = { owners: ['conda-forge'], subdirs, hasUnsupported: false };
    const mainThenForge: CondaChannels = { owners: ['main', 'conda-forge'], subdirs, hasUnsupported: false };
    let fetchStub: sinon.SinonStub;

    function jsonResponse(body: unknown): Response {
        return { ok: true, status: 200, json: () => Promise.resolve(body) } as Response;
    }

    function statusResponse(status: number): Response {
        return { ok: false, status } as Response;
    }

    function file(subdir: string, labels: string[] = ['main']) {
        return { attrs: { subdir }, labels };
    }

    /** The latest release of a package, with one installable file per platform. */
    function release(...platforms: string[]): Response {
        return jsonResponse({ distributions: platforms.map((subdir) => file(subdir)) });
    }

    function requestedPaths(): string[] {
        return fetchStub.args.map(([url]) => url.replace(API, ''));
    }

    /** Runs a lookup that must reject, and returns the error message. */
    async function lookupError(channels: CondaChannels): Promise<string> {
        try {
            await condaPackageExists('numpy', channels);
        } catch (e) {
            return (e as Error).message;
        }
        throw new Error('Expected the lookup to reject');
    }

    setup(() => {
        resetCondaLookupCacheForTests();
        fetchStub = sinon.stub(global, 'fetch');
    });

    teardown(() => {
        sinon.restore();
        resetCondaLookupCacheForTests();
    });

    test('asks for the latest release of the lowercase name, with a timeout', async () => {
        fetchStub.resolves(release('win-64'));

        expect(await condaPackageExists('PyYAML', forge)).to.be.true;

        expect(requestedPaths()).to.deep.equal(['/release/conda-forge/pyyaml/latest']);
        // Without a timeout, a hung request would block later lookups of the name.
        expect(fetchStub.firstCall.args[1].signal).to.be.instanceOf(AbortSignal);
    });

    test('accepts a package that is not specific to a platform', async () => {
        fetchStub.resolves(release('noarch'));

        expect(await condaPackageExists('altair', forge)).to.be.true;
    });

    test('accepts a package when only an older release supports the platform', async () => {
        fetchStub.onFirstCall().resolves(release('linux-64'));
        fetchStub.onSecondCall().resolves(jsonResponse({ files: [file('linux-64'), file('win-64')] }));

        expect(await condaPackageExists('tensorflow', forge)).to.be.true;
        expect(requestedPaths()).to.deep.equal([
            '/release/conda-forge/tensorflow/latest',
            '/package/conda-forge/tensorflow',
        ]);
    });

    test('rejects a package that no release provides for the platform, and caches it', async () => {
        fetchStub.onFirstCall().resolves(release('linux-64', 'osx-arm64'));
        fetchStub.onSecondCall().resolves(jsonResponse({ files: [file('linux-64'), file('osx-arm64')] }));

        expect(await condaPackageExists('uvloop', forge)).to.be.false;
        expect(await condaPackageExists('uvloop', forge)).to.be.false;
        expect(fetchStub.callCount).to.equal(2);
    });

    // On conda-forge, the only `redis` file is broken, and conda cannot install it.
    [
        { reason: 'is marked as broken', labels: ['main', 'broken'] },
        { reason: 'is not in the main label', labels: ['dev'] },
    ].forEach(({ reason, labels }) =>
        test(`rejects a package when its only file for the platform ${reason}`, async () => {
            const files = [file('noarch', labels), file('linux-64')];
            fetchStub.onFirstCall().resolves(jsonResponse({ distributions: files }));
            fetchStub.onSecondCall().resolves(jsonResponse({ files }));

            expect(await condaPackageExists('redis', forge)).to.be.false;
        }),
    );

    test('accepts a package when only the latest release is broken', async () => {
        const broken = file('win-64', ['main', 'broken']);
        fetchStub.onFirstCall().resolves(jsonResponse({ distributions: [broken] }));
        fetchStub.onSecondCall().resolves(jsonResponse({ files: [file('win-64'), broken] }));

        expect(await condaPackageExists('numpy', forge)).to.be.true;
    });

    test('returns false for a 404 and caches it', async () => {
        fetchStub.resolves(statusResponse(404));

        expect(await condaPackageExists('garfblatz', forge)).to.be.false;
        expect(await condaPackageExists('garfblatz', forge)).to.be.false;
        expect(fetchStub.calledOnce).to.be.true;
    });

    test('asks again once the TTL has elapsed', async () => {
        const clock = sinon.useFakeTimers();
        try {
            fetchStub.resolves(statusResponse(404));

            await condaPackageExists('numpy', forge);
            clock.tick(CONDA_LOOKUP_TTL_MS + 1);
            await condaPackageExists('numpy', forge);

            expect(fetchStub.calledTwice).to.be.true;
        } finally {
            clock.restore();
        }
    });

    test('shares an in-flight request', async () => {
        let respond!: (response: Response) => void;
        fetchStub.returns(
            new Promise<Response>((resolve) => {
                respond = resolve;
            }),
        );

        const lookups = Promise.all([condaPackageExists('numpy', forge), condaPackageExists('numpy', forge)]);
        respond(release('win-64'));

        expect(await lookups).to.deep.equal([true, true]);
        expect(fetchStub.calledOnce).to.be.true;
    });

    test('checks later channels when the first has no match', async () => {
        fetchStub.onFirstCall().resolves(statusResponse(404));
        fetchStub.onSecondCall().resolves(release('win-64'));

        expect(await condaPackageExists('numpy', mainThenForge)).to.be.true;
        expect(requestedPaths()).to.deep.equal(['/release/main/numpy/latest', '/release/conda-forge/numpy/latest']);
    });

    test('throws on an unexpected status and does not cache it', async () => {
        fetchStub.onFirstCall().resolves(statusResponse(503));
        fetchStub.onSecondCall().resolves(release('win-64'));

        expect(await lookupError(forge)).to.include('HTTP 503');
        expect(await condaPackageExists('numpy', forge)).to.be.true;
    });

    test('throws on a network error and does not cache it', async () => {
        fetchStub.onFirstCall().rejects(new TypeError('fetch failed'));
        fetchStub.onSecondCall().resolves(release('win-64'));

        expect(await lookupError(forge)).to.include('fetch failed');
        expect(await condaPackageExists('numpy', forge)).to.be.true;
    });

    test('throws on a response without the expected fields', async () => {
        fetchStub.resolves(jsonResponse({}));

        expect(await lookupError(forge)).to.include('Unexpected response');
    });

    test('offers a hit from a later channel when the first fails', async () => {
        fetchStub.onFirstCall().resolves(statusResponse(503));
        fetchStub.onSecondCall().resolves(release('win-64'));

        expect(await condaPackageExists('numpy', mainThenForge)).to.be.true;
    });

    test('throws for a miss when a channel is unsupported', async () => {
        fetchStub.resolves(statusResponse(404));

        expect(await lookupError({ ...forge, hasUnsupported: true })).to.include('cannot be checked');
    });

    test('makes no request when no channel is supported', async () => {
        const message = await lookupError({ owners: [], subdirs: [], hasUnsupported: true });

        expect(message).to.include('cannot be checked');
        expect(fetchStub.called).to.be.false;
    });
});
