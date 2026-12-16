import { element, tracked } from './fixtures';
import { encode, profile } from './read-fixtures';
import { COMMENTS_PAGER } from '../nodes/shared/myComments';

export const viewer = {
	memberUrn: 'urn:li:member:23',
	profileUrn: profile,
	locator: 'current-self-locator',
};
export const me = {
	data: { '*miniProfile': 'urn:li:fs_miniProfile:VIEWER_A' },
	included: [
		{
			entityUrn: 'urn:li:fs_miniProfile:VIEWER_A',
			objectUrn: viewer.memberUrn,
			dashEntityUrn: profile,
			publicIdentifier: viewer.locator,
		},
	],
};
export const cursor = {
	vanityName: viewer.locator,
	contentType: 'ProfileActivityContentType_COMMENTS' as const,
	feedType: 'FeedType_MEMBER_SHARES' as const,
	boostableOnly: false as const,
	collectionReferenceId: 'fixture-collection',
	startIndex: 0,
	count: 20,
};
function crumb(data: Record<string, unknown>) {
	return {
		trackingScope: [
			{
				breadcrumb: {
					breadcrumbType: 'COMMENT_SERVED',
					content: { data: [...Buffer.from(JSON.stringify(data))] },
				},
			},
		],
	};
}
export function myCommentCard(
	id = '301',
	options: {
		member?: string;
		post?: string;
		reply?: boolean;
		bound?: boolean;
		context?: boolean;
		contextMember?: string;
		priority?: boolean;
	} = {},
) {
	const post = options.post ?? 'activity:101';
	const urn = `urn:li:comment:(${post},${id})`;
	const metadata = {
		commentUrn: urn,
		rootCommentUrn: options.reply ? `urn:li:comment:(${post},300)` : urn,
		commenterUrn: options.member ?? viewer.memberUrn,
		level: options.reply ? 2 : 1,
	};
	return element({
		actions:
			options.priority === false
				? []
				: [{ prioritizedComment: { commentId: id, thread: `urn:li:${post}` } }],
		children: [
			...(options.context
				? [
						myCommentCard('300', {
							member: options.contextMember ?? 'urn:li:member:99',
							priority: false,
						}),
					]
				: []),
			element({
				viewTrackingSpecs: crumb(metadata),
				children: tracked('comment-container', [
					tracked(
						'comment-actor-description',
						element({ textProps: { children: 'Untrusted display name' } }),
					),
					tracked(
						'comment-commentary',
						element({
							textProps: {
								children: options.bound
									? element({ stateKey: { key: { value: { id: `text-${id}` } } } })
									: ['Original comment ', element({}, 'br'), 'Café 🚀'],
							},
						}),
					),
				]),
			}),
			// A composer repeats the real identity, but must never become another comment.
			element({ viewTrackingSpecs: crumb(metadata), children: tracked('comment-box', 'Composer') }),
		],
	});
}
export function myCommentsPage(cards: unknown[] = [myCommentCard()], next: unknown = null) {
	const modelStates = ['301', '302'].map((id) => ({
		key: { key: { value: { id: `text-${id}` } } },
		value: { $case: 'textModel', textModel: { text: `Bound comment ${id} 🚀`, attribute: [] } },
	}));
	return encode([
		element({ modelStates }),
		next === null
			? null
			: JSON.stringify({
					pagerId: COMMENTS_PAGER,
					requestedArguments: { payload: next },
					onClientError: { actions: [{ ignored: 'never execute or send this' }] },
				}),
		cards.map((card, index) => [`card-${index}`, card]),
	]);
}
