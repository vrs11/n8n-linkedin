import type { IExecuteFunctions } from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';
import { LinkedInLike } from '../nodes/LinkedInLike/LinkedInLike.node';
import {
	confirmedLike,
	likeBody,
	likeOptions,
	likePost,
	UNKNOWN_OUTCOME,
} from '../nodes/LinkedInLike/lib/like';
import { credentials, response } from './fixtures';
import { likeResult, reactionAction } from './like-fixtures';

const options = likeOptions('urn:li:ugcPost:101', {});
function context(urns: unknown[] = [options.postUrn], continueOnFail = false) {
	return {
		getInputData: () => urns.map(() => ({ json: {} })),
		getNodeParameter: vi.fn((name: string, index: number) =>
			name === 'postUrn' ? urns[index] : name === 'operation' ? 'likePost' : {},
		),
		getCredentials: vi.fn().mockResolvedValue(credentials),
		getExecutionCancelSignal: vi.fn<() => AbortSignal | undefined>(() => undefined),
		getNode: () => ({
			name: 'Like',
			type: 'test',
			typeVersion: 1,
			parameters: {},
			position: [0, 0],
		}),
		continueOnFail: () => continueOnFail,
		helpers: { httpRequest: vi.fn().mockResolvedValue(response(likeResult())) },
	};
}
const execute = (ctx: ReturnType<typeof context>) =>
	new LinkedInLike().execute.call(ctx as unknown as IExecuteFunctions);

describe('LinkedIn Like', () => {
	it.each(['activity', 'ugcPost'])(
		'accepts a permanent %s URN and preserves large IDs as strings',
		(type) => {
			const urn = `urn:li:${type}:1234567890123456789`;
			expect(likeOptions(` ${urn} `, {})).toEqual({ postUrn: urn, timeout: 25000 });
			const thread = likeBody(urn).requestedArguments.payload.threadUrn;
			expect(thread).toEqual(
				type === 'activity'
					? { threadUrnActivityThreadUrn: { activityUrn: { activityId: '1234567890123456789' } } }
					: {
							threadUrnUgcPostThreadUrn: {
								userGeneratedContentPostUrn: { userGeneratedContentId: '1234567890123456789' },
							},
						},
			);
		},
	);
	it.each([
		undefined,
		null,
		101,
		'',
		'101',
		'example-name',
		'https://www.linkedin.com/feed/update/urn:li:activity:101/',
		'urn:li:activity:0',
		'urn:li:activity:1e5',
		'urn:li:activity:101?x=y',
		'urn:li:share:101',
		'urn:li:member:101',
		'urn:li:comment:(activity:101,999)',
	])('rejects invalid post identifiers before credentials or HTTP (%j)', async (urn) => {
		const ctx = context([urn]);
		await expect(execute(ctx)).rejects.toThrow('Post URN');
		expect(ctx.getCredentials).not.toHaveBeenCalled();
		expect(ctx.helpers.httpRequest).not.toHaveBeenCalled();
	});
	it.each([null, [], { timeout: null }, { timeout: '5' }, { timeout: 0 }, { timeout: 1.5 }])(
		'rejects invalid timeout options (%j)',
		(value) => expect(() => likeOptions(options.postUrn, value)).toThrow(),
	);
	it('uses the captured Like payload without UI rollback callbacks or automatic retries', () => {
		const body = likeBody(options.postUrn);
		expect(body.requestId).toBe('com.linkedin.sdui.reactions.create');
		expect(body.serverRequest.requestedArguments).toMatchObject({
			requestedStateKeys: [],
			payload: { reactionType: 'ReactionType_LIKE', reactionSource: 'Update' },
		});
		expect(body.requestedArguments.payload).toEqual(body.serverRequest.requestedArguments.payload);
		expect(body.serverRequest).not.toHaveProperty('maxRetries');
		expect(body.serverRequest).not.toHaveProperty('onClientRequestFailureAction');
		expect(body.states).toEqual([]);
	});
	it('requires the commit for the exact typed post, never echoed or unrelated state', () => {
		expect(() => confirmedLike(likeResult(), options.postUrn)).not.toThrow();
		for (const bytes of [
			likeResult('urn:li:ugcPost:202'),
			likeResult('urn:li:activity:101'),
			likeResult(options.postUrn, [], []),
			Buffer.from(
				`0:${JSON.stringify({ states: [reactionAction(options.postUrn)], response: { errors: [], completionAction: { actions: [] } } })}\n`,
			),
		])
			expect(() => confirmedLike(bytes, options.postUrn)).toThrow(UNKNOWN_OUTCOME);
	});
	it.each([false, true])(
		'rejects a matching rollback even with a commit (rollback first=%s)',
		(first) => {
			const actions = [
				reactionAction(options.postUrn),
				reactionAction(options.postUrn, 'RollbackStates'),
			];
			expect(() =>
				confirmedLike(
					likeResult(options.postUrn, [], first ? actions.reverse() : actions),
					options.postUrn,
				),
			).toThrow('rolled back');
		},
	);
	it('rejects explicit server errors and error toasts even when there is a matching commit', () => {
		expect(() =>
			confirmedLike(likeResult(options.postUrn, [{ message: 'server-private' }]), options.postUrn),
		).toThrow('1 server error(s)');
		const error = {
			$type: 'proto.sdui.actions.core.ShowToast',
			value: { presetToast: { category: 'ToastPresetCategory_ERROR', text: ['server-private'] } },
		};
		expect(() =>
			confirmedLike(
				likeResult(options.postUrn, [], [reactionAction(options.postUrn), error]),
				options.postUrn,
			),
		).toThrow('submission failure');
	});
	it('resolves referenced response actions and state keys as data', () => {
		const bytes = Buffer.from(
			'0:{"response":"$1"}\n1:{"errors":"$2","completionAction":{"actions":"$3"}}\n2:[]\n3:[{"$type":"proto.sdui.actions.core.CommitStates","value":{"keys":"$4"}}]\n4:[{"key":{"value":"$5"}}]\n5:{"$case":"id","id":"reactionState-urn:li:ugcPost:101"}\n',
		);
		expect(() => confirmedLike(bytes, options.postUrn)).not.toThrow();
	});
	it('makes one authenticated POST per item and returns only confirmed, paired results', async () => {
		const ctx = context([options.postUrn, 'urn:li:activity:202']);
		ctx.helpers.httpRequest
			.mockResolvedValueOnce(response(likeResult()))
			.mockResolvedValueOnce(response(likeResult('urn:li:activity:202')));
		const [items] = await execute(ctx);
		expect(items.map((item) => item.pairedItem)).toEqual([{ item: 0 }, { item: 1 }]);
		expect(items.map((item) => item.json)).toEqual([
			{
				postUrn: options.postUrn,
				postUrl: `https://www.linkedin.com/feed/update/${options.postUrn}/`,
				reactionType: 'LIKE',
				liked: true,
			},
			{
				postUrn: 'urn:li:activity:202',
				postUrl: 'https://www.linkedin.com/feed/update/urn:li:activity:202/',
				reactionType: 'LIKE',
				liked: true,
			},
		]);
		expect(ctx.getCredentials.mock.calls).toEqual([
			['linkedInSessionApi', 0],
			['linkedInSessionApi', 1],
		]);
		expect(ctx.helpers.httpRequest).toHaveBeenCalledTimes(2);
		for (const [request] of ctx.helpers.httpRequest.mock.calls)
			expect(request).toMatchObject({
				url: 'https://www.linkedin.com/flagship-web/rsc-action/actions/server-request?sduiid=com.linkedin.sdui.reactions.create',
				method: 'POST',
				disableFollowRedirect: true,
				sendCredentialsOnCrossOriginRedirect: false,
				headers: { 'csrf-token': 'ajax:test-csrf-secret', 'x-li-rsc-stream': 'true' },
			});
	});
	it.each([302, 401, 403, 429, 500, 502, 503, 504])(
		'never retries HTTP %s writes and retains the status',
		async (status) => {
			const request = vi.fn().mockResolvedValue(response(Buffer.from('server-private'), status));
			await expect(likePost(request, credentials, options)).rejects.toThrow(`HTTP ${status}`);
			expect(request).toHaveBeenCalledTimes(1);
		},
	);
	it.each(['ETIMEDOUT', 'ECONNRESET', 'ENOTFOUND'])(
		'reports safe transport code %s without leaking data or retrying',
		async (code) => {
			const request = vi
				.fn()
				.mockRejectedValue(Object.assign(new Error('session-private'), { code }));
			const error = await likePost(request, credentials, options).catch((e: Error) => e);
			expect(error).toBeInstanceOf(Error);
			expect((error as Error).message).toContain(code);
			expect((error as Error).message).toContain(UNKNOWN_OUTCOME);
			expect((error as Error).message).not.toContain('session-private');
			expect(request).toHaveBeenCalledTimes(1);
		},
	);
	it.each([
		{ code: 'session-private', message: 'session-private', cause: { code: 'session-private' } },
		new Error('session-private'),
	])('does not expose arbitrary transport errors', async (error) => {
		const request = vi.fn().mockRejectedValue(error);
		await expect(likePost(request, credentials, options)).rejects.toThrow(UNKNOWN_OUTCOME);
		expect(request).toHaveBeenCalledTimes(1);
	});
	it.each([
		Buffer.from('<html>session-private</html>'),
		Buffer.from('session-private'),
		Buffer.from('0:{}\n'),
		likeResult(options.postUrn, [{ message: 'session-private' }]),
		Buffer.from('0:{"response":{"errors":[]}}\n'),
	])('does not claim success or leak contents for an unsupported response', async (body) => {
		const request = vi.fn().mockResolvedValue(response(body));
		const error = await likePost(request, credentials, options).catch((e: Error) => e);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toContain(UNKNOWN_OUTCOME);
		expect((error as Error).message).not.toContain('session-private');
		expect(request).toHaveBeenCalledTimes(1);
	});
	it('validates direct domain calls before HTTP', async () => {
		const request = vi.fn();
		await expect(
			likePost(request, credentials, { ...options, postUrn: 'urn:li:share:101' }),
		).rejects.toThrow('Post URN');
		expect(request).not.toHaveBeenCalled();
	});
	it('continues with paired errors and later valid items', async () => {
		const ctx = context(['bad', options.postUrn], true);
		const [items] = await execute(ctx);
		expect(items[0]).toMatchObject({
			json: { error: expect.stringContaining('Post URN') },
			pairedItem: { item: 0 },
		});
		expect(items[1]).toMatchObject({ json: { liked: true }, pairedItem: { item: 1 } });
		expect(ctx.helpers.httpRequest).toHaveBeenCalledTimes(1);
	});
	it('does not request credentials or network for empty input', async () => {
		const ctx = context([]);
		expect(await execute(ctx)).toEqual([[]]);
		expect(ctx.getCredentials).not.toHaveBeenCalled();
		expect(ctx.helpers.httpRequest).not.toHaveBeenCalled();
	});
	it('sanitizes credential errors', async () => {
		const ctx = context([options.postUrn], true);
		ctx.getCredentials.mockRejectedValue(new Error('session-private'));
		const [items] = await execute(ctx);
		expect(items[0].json.error).toContain('Could not load LinkedIn session credentials');
		expect(items[0].json.error).not.toContain('session-private');
	});
	it('does not send a request if cancelled during credential resolution', async () => {
		const ctx = context();
		const controller = new AbortController();
		ctx.getExecutionCancelSignal.mockReturnValue(controller.signal);
		ctx.getCredentials.mockImplementation(async () => {
			controller.abort();
			return credentials;
		});
		await expect(execute(ctx)).rejects.toThrow('cancelled before submission');
		expect(ctx.helpers.httpRequest).not.toHaveBeenCalled();
	});
	it.each([false, true])(
		'stops the batch if cancelled after submission (continue=%s)',
		async (continuing) => {
			const ctx = context([options.postUrn, options.postUrn], continuing);
			const controller = new AbortController();
			ctx.getExecutionCancelSignal.mockReturnValue(controller.signal);
			ctx.helpers.httpRequest.mockImplementationOnce(async () => {
				controller.abort();
				return response(likeResult());
			});
			await expect(execute(ctx)).rejects.toThrow(UNKNOWN_OUTCOME);
			expect(ctx.helpers.httpRequest).toHaveBeenCalledTimes(1);
		},
	);
});
