import { describe, expect, it, vi } from 'vitest';
import { LinkedInReadClient, readOptions } from '../nodes/shared/read';
import { profileUrn, viewerIdentity } from '../nodes/shared/identity';
import { getPersonPosts, parsePersonPosts, personPostLimit } from '../nodes/shared/personPosts';
import { readOwnComments } from '../nodes/shared/postComments';
import { credentials, response, element, tracked } from './fixtures';
import {
	comment,
	commentsPage,
	detail,
	me,
	nextPage,
	personCard,
	personPage,
	post,
	profile,
	profileResponse,
	replyControl,
	replyPage,
	viewer,
} from './read-fixtures';

function client(pages: Buffer[], options: Record<string, unknown> = {}) {
	const request = vi
		.fn()
		.mockResolvedValueOnce(response(Buffer.from(JSON.stringify(me))))
		.mockResolvedValueOnce(response(detail()));
	pages.forEach((p) => request.mockResolvedValueOnce(response(p)));
	return { request, reader: new LinkedInReadClient(request, credentials, readOptions(options)) };
}

describe('permanent identity and person posts', () => {
	it.each([
		'Example Person',
		'mutable-alias',
		'https://www.linkedin.com/in/example/',
		'urn:li:member:17',
		undefined,
	])('rejects non-profile entity input %j', (input) =>
		expect(() => profileUrn(input)).toThrow('permanent'),
	);
	it.each([0, 11, 1.5, '10', null])('rejects out-of-range limit %j', (value) =>
		expect(() => personPostLimit(value)).toThrow(),
	);
	it('follows the exact /me entity reference and never matches names', () => {
		expect(viewerIdentity(me).memberUrn).toBe(viewer);
		expect(() => viewerIdentity({ ...me, data: { '*miniProfile': 'wrong-reference' } })).toThrow();
	});
	it('resolves a current locator from the permanent ID and does not expose it', async () => {
		const request = vi
			.fn()
			.mockResolvedValueOnce(response(Buffer.from(JSON.stringify(profileResponse))))
			.mockResolvedValueOnce(response(personPage()));
		const posts = await getPersonPosts(
			new LinkedInReadClient(request, credentials, readOptions({})),
			profile,
			1,
		);
		expect(request.mock.calls[0][0].url).toContain(encodeURIComponent(profile));
		expect(JSON.parse(request.mock.calls[1][0].body).clientArguments.payload.vanityName).toBe(
			'fresh-request-locator',
		);
		expect(posts[0]).toMatchObject({
			targetProfileUrn: profile,
			urn: post,
			author: { profileUrn: profile },
		});
		expect(JSON.stringify(posts)).not.toContain('fresh-request-locator');
	});
	it('rejects an ID resolver mismatch without requesting activity', async () => {
		const request = vi.fn().mockResolvedValue(
			response(
				Buffer.from(
					JSON.stringify({
						data: { ...profileResponse.data, entityUrn: 'urn:li:fsd_profile:OTHER_ID' },
					}),
				),
			),
		);
		await expect(
			getPersonPosts(new LinkedInReadClient(request, credentials, readOptions({})), profile, 1),
		).rejects.toThrow('different');
		expect(request).toHaveBeenCalledTimes(1);
	});
	it('deduplicates canonical repost threads before applying the output cap', () => {
		const posts = parsePersonPosts(
			personPage([personCard('101'), personCard('102', '101'), personCard('103')]),
			{ profileUrn: profile, memberUrn: 'urn:li:member:23' },
			10,
		);
		expect(posts.map((p) => p.urn)).toEqual([post, 'urn:li:activity:103']);
	});
	it('recognizes explicit empty activity and rejects unrecognized layouts', () => {
		expect(
			parsePersonPosts(personPage([]), { profileUrn: profile, memberUrn: 'urn:li:member:23' }, 10),
		).toEqual([]);
		expect(() =>
			parsePersonPosts(
				Buffer.from('0:null\n'),
				{ profileUrn: profile, memberUrn: 'urn:li:member:23' },
				10,
			),
		).toThrow();
	});
});

describe('own-comment reads', () => {
	it('keeps UGC comment threads typed throughout the request and ownership check', async () => {
		const ugc = 'urn:li:ugcPost:101';
		const bootstrap = detail({
			threadUrnUgcPostThreadUrn: { userGeneratedContentPostUrn: { userGeneratedContentId: '101' } },
		});
		const page = commentsPage([comment('501', viewer, { threadType: 'ugcPost' })], {
			threadType: 'ugcPost',
		});
		const { reader, request } = client([page]);
		request
			.mockReset()
			.mockResolvedValueOnce(response(Buffer.from(JSON.stringify(me))))
			.mockResolvedValueOnce(response(bootstrap))
			.mockResolvedValueOnce(response(page));
		expect(await readOwnComments(reader, ugc, 'all', false)).toMatchObject({
			postUrn: ugc,
			hasCommented: true,
			complete: true,
			comments: [{ threadUrn: ugc }],
		});
		expect(
			JSON.parse(request.mock.calls[2][0].body).clientArguments.payload.threadUrn,
		).toHaveProperty('threadUrnUgcPostThreadUrn');
	});
	it('recognizes permanent organization actors as different from the signed-in member', async () => {
		const { reader } = client([commentsPage([comment('501', 'urn:li:organization:17')])]);
		expect(await readOwnComments(reader, post, 'all', true)).toMatchObject({
			hasCommented: false,
			checkedCompletely: true,
		});
	});
	it('finds an own reply behind a server-supplied reply fetch control', async () => {
		const { reader, request } = client([
			commentsPage([comment('501', 'urn:li:member:99', { replies: 1 }), replyControl()], {
				total: 2,
			}),
			replyPage([comment('502', viewer, { root: '501' })]),
		]);
		expect(await readOwnComments(reader, post, 'all', true)).toMatchObject({
			hasCommented: true,
			pagesRead: 2,
			matchedCommentId: '502',
		});
		expect(request.mock.calls[3][0].url).toContain(
			'com.linkedin.sdui.feed.update.comments.fetchReplies',
		);
	});
	it('completes an all-scope negative only after loading the declared replies', async () => {
		const { reader } = client([
			commentsPage([comment('501', 'urn:li:member:99', { replies: 1 }), replyControl()], {
				total: 2,
			}),
			replyPage([comment('502', 'urn:li:member:98', { root: '501' })]),
		]);
		expect(await readOwnComments(reader, post, 'all', false)).toMatchObject({
			hasCommented: false,
			complete: true,
			commentsScanned: 2,
			pagesRead: 2,
		});
	});
	it('follows a replacement reply control for another reply page', async () => {
		const { reader } = client([
			commentsPage([comment('501', 'urn:li:member:99', { replies: 2 }), replyControl()], {
				total: 3,
			}),
			replyPage(
				[comment('502', 'urn:li:member:98', { root: '501' })],
				replyControl('501', 'next-reply-cursor'),
			),
			replyPage([comment('503', viewer, { root: '501' })]),
		]);
		expect(await readOwnComments(reader, post, 'all', false)).toMatchObject({
			hasCommented: true,
			complete: true,
			pagesRead: 3,
		});
	});
	it('shares the page cap with reply requests and leaves unfinished coverage unknown', async () => {
		const { reader, request } = client(
			[
				commentsPage([comment('501', 'urn:li:member:99', { replies: 1 }), replyControl()], {
					total: 2,
				}),
			],
			{ maxPages: 1 },
		);
		expect(await readOwnComments(reader, post, 'all', true)).toMatchObject({
			hasCommented: null,
			reason: 'maximum_pages',
		});
		expect(request).toHaveBeenCalledTimes(3);
	});
	it('rejects a reply fetch response for a different root comment', async () => {
		const { reader } = client([
			commentsPage([comment('501', 'urn:li:member:99', { replies: 1 }), replyControl()], {
				total: 2,
			}),
			replyPage([comment('502', viewer, { root: '999' })]),
		]);
		await expect(readOwnComments(reader, post, 'all', true)).rejects.toThrow('inconsistent');
	});
	it('returns unknown for an orphaned reply even when the reported total matches', async () => {
		const { reader } = client([
			commentsPage([comment('502', 'urn:li:member:99', { root: '501' })]),
		]);
		expect(await readOwnComments(reader, post, 'all', true)).toMatchObject({
			hasCommented: null,
			checkedCompletely: false,
		});
	});
	it('detects a repeated continuation without issuing the same request forever', async () => {
		const page = commentsPage([comment('501', 'urn:li:member:99')], {
			total: 3,
			next: nextPage('same-cursor'),
		});
		const { reader, request } = client([page, page]);
		expect(await readOwnComments(reader, post, 'all', true)).toMatchObject({
			hasCommented: null,
			reason: 'repeated_cursor',
			pagesRead: 2,
		});
		expect(request).toHaveBeenCalledTimes(4);
	});
	it('does not confirm absence when the thread count changes between pages', async () => {
		const { reader } = client([
			commentsPage([comment('501', 'urn:li:member:99')], { total: 3, next: nextPage('next') }),
			commentsPage([comment('502', 'urn:li:member:99')], { total: 2 }),
		]);
		expect(await readOwnComments(reader, post, 'all', true)).toMatchObject({
			hasCommented: null,
			reason: 'thread_changed_during_collection',
		});
	});
	it('compares member IDs and returns only own text in collection mode', async () => {
		const { reader } = client([
			commentsPage([
				comment('501', 'urn:li:member:99', { text: 'private other text' }),
				comment('502', viewer, { text: 'my text' }),
			]),
		]);
		const r = await readOwnComments(reader, post, 'all', false);
		expect(r).toMatchObject({ hasCommented: true, checkedCompletely: true, commentsScanned: 2 });
		expect(r.comments.map((c) => c.text)).toEqual(['my text']);
		expect(JSON.stringify(r)).not.toContain('private other text');
	});
	it('returns an item-compatible complete negative result with an empty array', async () => {
		const { reader } = client([commentsPage([comment('501', 'urn:li:member:99')])]);
		expect(await readOwnComments(reader, post, 'all', false)).toMatchObject({
			hasCommented: false,
			status: 'notCommented',
			complete: true,
			comments: [],
		});
	});
	it('returns false for a verified empty thread, not for missing metadata', async () => {
		expect(
			await readOwnComments(client([commentsPage([])]).reader, post, 'all', true),
		).toMatchObject({ hasCommented: false, checkedCompletely: true });
		expect(
			await readOwnComments(client([commentsPage([], { total: null })]).reader, post, 'all', true),
		).toMatchObject({ hasCommented: null, checkedCompletely: false });
	});
	it('follows the server continuation to an own comment on a later page', async () => {
		const { reader, request } = client([
			commentsPage([comment('501', 'urn:li:member:99')], {
				total: 2,
				next: nextPage('opaque-cursor'),
			}),
			commentsPage([comment('502')], { total: 2 }),
		]);
		expect(await readOwnComments(reader, post, 'all', true)).toMatchObject({
			hasCommented: true,
			pagesRead: 2,
		});
		expect(JSON.parse(request.mock.calls[3][0].body).clientArguments.payload.token).toBe(
			'opaque-cursor',
		);
	});
	it('stops at a positive match even if there are additional pages', async () => {
		const { reader, request } = client([
			commentsPage([comment()], { total: 10, next: nextPage('next') }),
		]);
		expect(await readOwnComments(reader, post, 'all', true)).toMatchObject({
			hasCommented: true,
			checkedCompletely: false,
			comments: [],
		});
		expect(request).toHaveBeenCalledTimes(3);
	});
	it.each(['hidden', 'unknown-author', 'unloaded-replies', 'maximum-pages'])(
		'never returns false for %s',
		async (kind) => {
			const c =
				kind === 'unknown-author'
					? comment('501', null)
					: comment('501', 'urn:li:member:99', { replies: kind === 'unloaded-replies' ? 1 : 0 });
			const { reader } = client(
				[
					commentsPage([c], {
						total: kind === 'unloaded-replies' ? 2 : 1,
						hidden: kind === 'hidden',
						...(kind === 'maximum-pages' ? { next: nextPage('next') } : {}),
					}),
				],
				{ maxPages: 1 },
			);
			expect(await readOwnComments(reader, post, 'all', true)).toMatchObject({
				hasCommented: null,
				checkedCompletely: false,
			});
		},
	);
	it('counts an own reply only when the chosen scope includes replies', async () => {
		const page = commentsPage([
			comment('501', 'urn:li:member:99', { replies: 1 }),
			comment('502', viewer, { root: '501' }),
		]);
		expect(await readOwnComments(client([page]).reader, post, 'all', true)).toMatchObject({
			hasCommented: true,
		});
		expect(await readOwnComments(client([page]).reader, post, 'topLevel', true)).toMatchObject({
			hasCommented: false,
			checkedCompletely: true,
		});
	});
	it('excludes reply-composer optimistic templates from actual comments', async () => {
		const composer = tracked('comment-box', comment('502', viewer));
		const { reader } = client([
			commentsPage([comment('501', 'urn:li:member:99'), composer], { total: 1 }),
		]);
		expect(await readOwnComments(reader, post, 'all', true)).toMatchObject({
			hasCommented: false,
			commentsScanned: 1,
		});
	});
	it('rejects wrong-thread metadata instead of using a name or URL fallback', async () => {
		const c = comment();
		const p = c[3] as Record<string, unknown>;
		p.viewTrackingSpecs = {
			trackingScope: [
				{
					breadcrumb: {
						breadcrumbType: 'COMMENT_SERVED',
						content: {
							data: [
								...Buffer.from(
									JSON.stringify({
										commentUrn: 'urn:li:comment:(activity:999,501)',
										rootCommentUrn: 'urn:li:comment:(activity:999,501)',
										commenterUrn: viewer,
										level: 1,
										totalReplies: 0,
									}),
								),
							],
						},
					},
				},
			],
		};
		await expect(
			readOwnComments(client([commentsPage([c])]).reader, post, 'all', true),
		).rejects.toThrow('inconsistent');
	});
	it('keeps network errors sanitized and never reports absence', async () => {
		const { reader, request } = client([]);
		request.mockRejectedValueOnce(new Error('credential-secret'));
		await expect(readOwnComments(reader, post, 'all', true)).rejects.not.toThrow(
			'credential-secret',
		);
	});
	it('aborts before starting any request', async () => {
		const controller = new AbortController();
		controller.abort();
		const request = vi.fn();
		await expect(
			readOwnComments(
				new LinkedInReadClient(request, credentials, readOptions({}), controller.signal),
				post,
				'all',
				true,
			),
		).rejects.toThrow('cancelled');
		expect(request).not.toHaveBeenCalled();
	});
	it('cannot call the comment publishing endpoint through the read transport', async () => {
		const request = vi.fn();
		const reader = new LinkedInReadClient(request, credentials, readOptions({}));
		await expect(
			reader.request(
				'/flagship-web/rsc-action/actions/server-request?sduiid=com.linkedin.sdui.comments.createComment',
				'POST',
				element({}),
			),
		).rejects.toThrow('read endpoint');
		expect(request).not.toHaveBeenCalled();
	});
});
