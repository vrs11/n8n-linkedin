import { describe, expect, it, vi } from 'vitest';
import { getMyComments, parseMyCommentsPage } from '../nodes/shared/myComments';
import { LinkedInReadClient, readOptions } from '../nodes/shared/read';
import { viewerIdentity } from '../nodes/shared/identity';
import { credentials, response } from './fixtures';
import { cursor, me, myCommentCard, myCommentsPage, viewer } from './my-comments-fixtures';

function client(request: ReturnType<typeof vi.fn>) {
	return new LinkedInReadClient(request, credentials, readOptions({}));
}
describe('my comments author activity feed', () => {
	it('extracts typed permanent IDs and original text without composer or display names', () => {
		const result = parseMyCommentsPage(myCommentsPage([myCommentCard()]), viewer, cursor);
		expect(result.comments).toEqual([
			{
				commentUrn: 'urn:li:comment:(activity:101,301)',
				commentId: '301',
				postUrn: 'urn:li:activity:101',
				postUrl: 'https://www.linkedin.com/feed/update/urn:li:activity:101/',
				rootCommentUrn: 'urn:li:comment:(activity:101,301)',
				isReply: false,
				text: 'Original comment\nCafé 🚀',
				author: { memberUrn: viewer.memberUrn, profileUrn: viewer.profileUrn },
			},
		]);
		expect(result.next).toBeNull();
	});
	it('loads initial bound TextModel content and preserves UGC threads', () => {
		const { comments } = parseMyCommentsPage(
			myCommentsPage([myCommentCard('301', { bound: true, post: 'ugcPost:202' })]),
			viewer,
			cursor,
		);
		expect(comments[0]).toMatchObject({
			text: 'Bound comment 301 🚀',
			postUrn: 'urn:li:ugcPost:202',
		});
	});
	it('returns an own reply while excluding its other-author parent context', () => {
		const { comments } = parseMyCommentsPage(
			myCommentsPage([myCommentCard('301', { reply: true, context: true })]),
			viewer,
			cursor,
		);
		expect(comments).toHaveLength(1);
		expect(comments[0]).toMatchObject({
			isReply: true,
			rootCommentUrn: 'urn:li:comment:(activity:101,300)',
		});
	});
	it('does not count the account’s own older parent as a second recent comment', () => {
		const { comments } = parseMyCommentsPage(
			myCommentsPage([
				myCommentCard('301', { reply: true, context: true, contextMember: viewer.memberUrn }),
			]),
			viewer,
			cursor,
		);
		expect(comments.map((comment) => comment.commentId)).toEqual(['301']);
	});
	it('rejects a card without an explicit selected-comment identity', () => {
		expect(() =>
			parseMyCommentsPage(
				myCommentsPage([myCommentCard('301', { priority: false })]),
				viewer,
				cursor,
			),
		).toThrow('inconsistent');
	});
	it('rejects a different author instead of treating that feed as empty', () => {
		expect(() =>
			parseMyCommentsPage(
				myCommentsPage([myCommentCard('301', { member: 'urn:li:member:99' })]),
				viewer,
				cursor,
			),
		).toThrow('inconsistent');
	});
	it('recognizes explicit exhausted empty pages and rejects malformed cards', () => {
		expect(parseMyCommentsPage(myCommentsPage([]), viewer, cursor)).toEqual({
			comments: [],
			next: null,
		});
		expect(() => parseMyCommentsPage(myCommentsPage([{}]), viewer, cursor)).toThrow();
	});
	it.each([
		{ ...cursor, startIndex: 0, token: 'token' },
		{ ...cursor, startIndex: 20, token: 'token', vanityName: 'wrong-account' },
		{ ...cursor, startIndex: 20, token: 'token', contentType: 'ProfileActivityContentType_POSTS' },
		{ ...cursor, startIndex: 20, token: 'token', collectionReferenceId: 'wrong-collection' },
		{ ...cursor, startIndex: 20, token: '' },
	])('rejects stalled or mismatched continuations', (next) => {
		expect(() => parseMyCommentsPage(myCommentsPage([], next), viewer, cursor)).toThrow();
	});
	it('follows opaque server offsets, deduplicates comments, and retains multiple comments on the same post', async () => {
		const request = vi.fn().mockImplementation(async (options) => {
			if (options.method === 'GET') return response(Buffer.from(JSON.stringify(me)));
			const payload = JSON.parse(options.body).clientArguments.payload;
			return response(
				payload.startIndex === 0
					? myCommentsPage([myCommentCard('301')], {
							...payload,
							startIndex: 20,
							count: 20,
							token: 'server-token',
						})
					: myCommentsPage([myCommentCard('301'), myCommentCard('302'), myCommentCard('303')]),
			);
		});
		const comments = await getMyComments(client(request), 2);
		expect(comments.map((c) => c.commentId)).toEqual(['301', '302']);
		expect(request).toHaveBeenCalledTimes(3);
		expect(request.mock.calls[0][0].url).toBe('https://www.linkedin.com/voyager/api/me');
		const body = JSON.parse(request.mock.calls[2][0].body);
		expect(body.clientArguments.payload).toMatchObject({
			startIndex: 20,
			token: 'server-token',
			count: 20,
		});
		expect(body.paginationRequest.onClientError).toBeUndefined();
		expect(JSON.stringify(comments)).not.toContain('server-token');
		expect(JSON.stringify(comments)).not.toContain(viewer.locator);
		expect(request.mock.calls.every(([o]) => !o.url.includes('comments.fetch'))).toBe(true);
	});
	it('fails on the page bound rather than returning an incomplete collection', async () => {
		const request = vi.fn().mockImplementation(async (o) =>
			o.method === 'GET'
				? response(Buffer.from(JSON.stringify(me)))
				: response(
						myCommentsPage([myCommentCard()], {
							...JSON.parse(o.body).clientArguments.payload,
							startIndex: 20,
							token: 'next',
						}),
					),
		);
		await expect(getMyComments(client(request), 2, 1)).rejects.toThrow('Maximum Pages reached');
	});
	it('dereferences the exact self identity and rejects an unresolved reference', async () => {
		const request = vi.fn().mockResolvedValue(
			response(
				Buffer.from(
					JSON.stringify({
						...me,
						data: { '*miniProfile': 'missing-reference' },
					}),
				),
			),
		);
		await expect(viewerIdentity(client(request))).rejects.toThrow('signed-in');
		expect(request).toHaveBeenCalledTimes(1);
	});
});
