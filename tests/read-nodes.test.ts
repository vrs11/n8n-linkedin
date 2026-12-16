import type { IExecuteFunctions } from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';
import { LinkedInPersonPosts } from '../nodes/LinkedInPersonPosts/LinkedInPersonPosts.node';
import { LinkedInMyComments } from '../nodes/LinkedInMyComments/LinkedInMyComments.node';
import { me, myCommentCard, myCommentsPage } from './my-comments-fixtures';
import { credentials, response } from './fixtures';
import { personCard, personPage, profile, profileResponse } from './read-fixtures';

const person = { operation: 'getPosts', profileUrn: profile, limit: 1, options: {} };
function context(parameters: Record<string, unknown>[], continueOnFail = false) {
	return {
		getInputData: () => parameters.map((p) => ({ json: p })),
		getNodeParameter: vi.fn(
			(name: string, index: number, fallback?: unknown) => parameters[index][name] ?? fallback,
		),
		getCredentials: vi.fn().mockResolvedValue(credentials),
		getExecutionCancelSignal: vi.fn<() => AbortSignal | undefined>(() => undefined),
		getNode: () => ({
			name: 'LinkedIn Person Posts',
			type: 'test',
			typeVersion: 1,
			parameters: {},
			position: [0, 0],
		}),
		continueOnFail: () => continueOnFail,
		helpers: { httpRequest: vi.fn() },
	};
}
const execute = (ctx: ReturnType<typeof context>) =>
	new LinkedInPersonPosts().execute.call(ctx as unknown as IExecuteFunctions);

describe('LinkedIn Person Posts n8n adapter', () => {
	it('does not request credentials or network for empty input', async () => {
		const ctx = context([]);
		expect(await execute(ctx)).toEqual([[]]);
		expect(ctx.getCredentials).not.toHaveBeenCalled();
		expect(ctx.helpers.httpRequest).not.toHaveBeenCalled();
	});
	it.each([
		{ ...person, limit: 11 },
		{ ...person, profileUrn: 'mutable-alias' },
	])('validates parameters before credentials', async (params) => {
		const ctx = context([params]);
		await expect(execute(ctx)).rejects.toThrow();
		expect(ctx.getCredentials).not.toHaveBeenCalled();
	});
	it('evaluates per-person limits and pairs each returned post', async () => {
		const ctx = context([person, { ...person, limit: 2 }]);
		ctx.helpers.httpRequest.mockImplementation(async (options) =>
			options.method === 'GET'
				? response(Buffer.from(JSON.stringify(profileResponse)))
				: response(personPage([personCard('101'), personCard('102')])),
		);
		const [items] = await execute(ctx);
		expect(items.map((i) => i.pairedItem)).toEqual([{ item: 0 }, { item: 1 }, { item: 1 }]);
		expect(ctx.getCredentials.mock.calls).toEqual([
			['linkedInSessionApi', 0],
			['linkedInSessionApi', 1],
		]);
	});
	it('preserves sanitized errors when continuing after failure', async () => {
		const ctx = context([person], true);
		ctx.getCredentials.mockRejectedValue(new Error('credential-secret'));
		const [items] = await execute(ctx);
		expect(items[0]).toMatchObject({
			json: { error: 'Could not load LinkedIn session credentials.' },
			pairedItem: { item: 0 },
		});
		expect(JSON.stringify(items)).not.toContain('credential-secret');
	});
	it('propagates cancellation even with error continuation', async () => {
		const ctx = context([person], true);
		const controller = new AbortController();
		ctx.getExecutionCancelSignal.mockReturnValue(controller.signal);
		ctx.getCredentials.mockImplementation(async () => {
			controller.abort();
			return credentials;
		});
		await expect(execute(ctx)).rejects.toThrow('cancelled');
		expect(ctx.helpers.httpRequest).not.toHaveBeenCalled();
	});
});

describe('LinkedIn My Comments n8n adapter', () => {
	const params = { operation: 'loadMyComments', limit: 1, options: {} };
	const run = (ctx: ReturnType<typeof context>) =>
		new LinkedInMyComments().execute.call(ctx as unknown as IExecuteFunctions);
	it('uses each input limit and pairs each returned comment', async () => {
		const ctx = context([params, { ...params, limit: 2 }]);
		ctx.helpers.httpRequest.mockImplementation(async (o) =>
			o.method === 'GET'
				? response(Buffer.from(JSON.stringify(me)))
				: response(myCommentsPage([myCommentCard('301'), myCommentCard('302')])),
		);
		const [items] = await run(ctx);
		expect(items.map((i) => i.pairedItem)).toEqual([{ item: 0 }, { item: 1 }, { item: 1 }]);
		expect(items.map((i) => i.json.commentId)).toEqual(['301', '301', '302']);
	});
	it.each([0, '5', 1.5, Number.MAX_SAFE_INTEGER + 1, null])(
		'rejects invalid limits before credentials',
		async (limit) => {
			const ctx = context([{ ...params, limit }]);
			await expect(run(ctx)).rejects.toThrow();
			expect(ctx.getCredentials).not.toHaveBeenCalled();
		},
	);
	it('validates page limits before credentials', async () => {
		const ctx = context([{ ...params, options: { maxPages: null } }]);
		await expect(run(ctx)).rejects.toThrow('Maximum Pages');
		expect(ctx.getCredentials).not.toHaveBeenCalled();
	});
	it('performs no work for empty input', async () => {
		const ctx = context([]);
		expect(await run(ctx)).toEqual([[]]);
		expect(ctx.getCredentials).not.toHaveBeenCalled();
	});
	it('sanitizes credential errors and pairs the error item', async () => {
		const ctx = context([params], true);
		ctx.getCredentials.mockRejectedValue(new Error('private-cookie'));
		expect(await run(ctx)).toEqual([
			[
				{
					json: { error: 'Could not load LinkedIn session credentials.' },
					pairedItem: { item: 0 },
				},
			],
		]);
	});
	it('stops cancellation even when continuing on failure', async () => {
		const ctx = context([params], true);
		ctx.getExecutionCancelSignal.mockReturnValue(AbortSignal.abort());
		await expect(run(ctx)).rejects.toThrow('cancelled');
		expect(ctx.helpers.httpRequest).not.toHaveBeenCalled();
	});
});
