import type { IExecuteFunctions } from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';
import { LinkedInPersonPosts } from '../nodes/LinkedInPersonPosts/LinkedInPersonPosts.node';
import { LinkedInPostComments } from '../nodes/LinkedInPostComments/LinkedInPostComments.node';
import { credentials, response } from './fixtures';
import {
	comment,
	commentsPage,
	detail,
	me,
	personCard,
	personPage,
	post,
	profile,
	profileResponse,
} from './read-fixtures';

const person = { operation: 'getPosts', profileUrn: profile, limit: 1, options: {} };
const comments = { operation: 'hasMyComment', postUrn: post, scope: 'all', options: {} };
function context(parameters: Record<string, unknown>[], continueOnFail = false) {
	return {
		getInputData: () => parameters.map((p) => ({ json: p })),
		getNodeParameter: vi.fn(
			(name: string, index: number, fallback?: unknown) => parameters[index][name] ?? fallback,
		),
		getCredentials: vi.fn().mockResolvedValue(credentials),
		getExecutionCancelSignal: vi.fn<() => AbortSignal | undefined>(() => undefined),
		getNode: () => ({
			name: 'LinkedIn read',
			type: 'test',
			typeVersion: 1,
			parameters: {},
			position: [0, 0],
		}),
		continueOnFail: () => continueOnFail,
		helpers: { httpRequest: vi.fn() },
	};
}
const execute = (
	node: LinkedInPersonPosts | LinkedInPostComments,
	ctx: ReturnType<typeof context>,
) => node.execute.call(ctx as unknown as IExecuteFunctions);

describe('new LinkedIn n8n adapters', () => {
	it.each([new LinkedInPersonPosts(), new LinkedInPostComments()])(
		'does not request credentials or network for empty input',
		async (node) => {
			const ctx = context([]);
			expect(await execute(node, ctx)).toEqual([[]]);
			expect(ctx.getCredentials).not.toHaveBeenCalled();
			expect(ctx.helpers.httpRequest).not.toHaveBeenCalled();
		},
	);
	it.each([
		[new LinkedInPersonPosts(), { ...person, limit: 11 }],
		[new LinkedInPersonPosts(), { ...person, profileUrn: 'mutable-alias' }],
		[new LinkedInPostComments(), { ...comments, postUrn: 'https://linkedin.com/feed/update/101/' }],
		[new LinkedInPostComments(), { ...comments, scope: 'unknown' }],
	])('validates parameters before credentials', async (node, params) => {
		const ctx = context([params]);
		await expect(execute(node, ctx)).rejects.toThrow();
		expect(ctx.getCredentials).not.toHaveBeenCalled();
	});
	it('evaluates per-person limits and pairs each returned post', async () => {
		const ctx = context([person, { ...person, limit: 2 }]);
		ctx.helpers.httpRequest.mockImplementation(async (options) =>
			options.method === 'GET'
				? response(Buffer.from(JSON.stringify(profileResponse)))
				: response(personPage([personCard('101'), personCard('102')])),
		);
		const [items] = await execute(new LinkedInPersonPosts(), ctx);
		expect(items.map((i) => i.pairedItem)).toEqual([{ item: 0 }, { item: 1 }, { item: 1 }]);
		expect(ctx.getCredentials.mock.calls).toEqual([
			['linkedInSessionApi', 0],
			['linkedInSessionApi', 1],
		]);
	});
	it.each(['getMyComments', 'hasMyComment'])(
		'keeps the input post in output when %s finds no own comments',
		async (operation) => {
			const ctx = context([{ ...comments, operation }]);
			ctx.helpers.httpRequest
				.mockResolvedValueOnce(response(Buffer.from(JSON.stringify(me))))
				.mockResolvedValueOnce(response(detail()))
				.mockResolvedValueOnce(response(commentsPage([comment('501', 'urn:li:member:99')])));
			const [items] = await execute(new LinkedInPostComments(), ctx);
			expect(items).toHaveLength(1);
			expect(items[0]).toMatchObject({
				json: { postUrn: post, hasCommented: false, checkedCompletely: true, comments: [] },
				pairedItem: { item: 0 },
			});
		},
	);
	it('preserves unknown status and sanitized errors when continuing after failure', async () => {
		const ctx = context([comments], true);
		ctx.getCredentials.mockRejectedValue(new Error('credential-secret'));
		const [items] = await execute(new LinkedInPostComments(), ctx);
		expect(items[0]).toMatchObject({
			json: { postUrn: post, hasCommented: null, status: 'unknown', checkedCompletely: false },
			pairedItem: { item: 0 },
		});
		expect(JSON.stringify(items)).not.toContain('credential-secret');
	});
	it.each([new LinkedInPersonPosts(), new LinkedInPostComments()])(
		'propagates cancellation even with error continuation',
		async (node) => {
			const ctx = context([node instanceof LinkedInPersonPosts ? person : comments], true);
			const controller = new AbortController();
			ctx.getExecutionCancelSignal.mockReturnValue(controller.signal);
			ctx.getCredentials.mockImplementation(async () => {
				controller.abort();
				return credentials;
			});
			await expect(execute(node, ctx)).rejects.toThrow('cancelled');
			expect(ctx.helpers.httpRequest).not.toHaveBeenCalled();
		},
	);
});
