import { element, tracked } from './fixtures';
import { COMMENTS_PAGER, RECENT_COMMENTS, FETCH_REPLIES } from '../nodes/shared/postComments';

export const profile = 'urn:li:fsd_profile:PROFILE_A';
export const viewer = 'urn:li:member:17';
export const post = 'urn:li:activity:101';
export const me = {
	data: { '*miniProfile': 'urn:li:fs_miniProfile:VIEWER_A' },
	included: [
		{
			entityUrn: 'urn:li:fs_miniProfile:VIEWER_A',
			objectUrn: viewer,
			dashEntityUrn: 'urn:li:fsd_profile:VIEWER_A',
			publicIdentifier: 'mutable-display-alias',
		},
	],
};
export const profileResponse = {
	data: {
		entityUrn: profile,
		objectUrn: 'urn:li:member:23',
		publicIdentifier: 'fresh-request-locator',
	},
	included: [],
};
export const encode = (root: unknown): Buffer =>
	Buffer.from(`0:${JSON.stringify(root)}\nff:I["never-load",[],"fixture"]\n`);
export const state = (key: string, value: unknown, type = 'intValue') => ({
	key: { key: { value: { $case: 'id', id: key } } },
	value: { $case: type, [type]: value },
});
const crumb = (type: string, data: unknown) => ({
	breadcrumbType: type,
	content: { type: 'Buffer', data: [...Buffer.from(JSON.stringify(data))] },
});
export const thread = { threadUrnActivityThreadUrn: { activityUrn: { activityId: '101' } } };
export function nextPage(token?: string) {
	return {
		$type: 'proto.sdui.actions.requests.PaginationRequest',
		pagerId: COMMENTS_PAGER,
		requestedArguments: {
			$type: 'proto.sdui.actions.requests.RequestedArguments',
			requestedStateKeys: [{ key: { value: { $case: 'id', id: 'page-size' } } }],
			payload: {
				threadUrn: thread,
				sortOrder: RECENT_COMMENTS,
				dynamicInitialPageSize: { key: 'page-size', namespace: 'MemoryNamespace' },
				...(token ? { token } : {}),
			},
			requestMetadata: {},
		},
		trigger: { $case: 'itemDistanceTrigger', itemDistanceTrigger: {} },
		retryCount: 2,
	};
}
export function detail(targetThread: Record<string, unknown> = thread) {
	const next = nextPage();
	const request = {
		...next,
		requestedArguments: {
			...next.requestedArguments,
			payload: { ...next.requestedArguments.payload, threadUrn: targetThread },
		},
	};
	return encode(
		element({
			modelStates: [state('page-size', 4)],
			children: tracked(
				'comment-sort-toggle-recent',
				element({
					triggers: [{ action: { actions: [{ value: { nextPageRequest: request } }] } }],
				}),
			),
		}),
	);
}
export function comment(
	id = '501',
	member: string | null = viewer,
	options: {
		root?: string;
		replies?: number;
		text?: string;
		threadType?: 'activity' | 'ugcPost';
	} = {},
) {
	const type = options.threadType ?? 'activity';
	const sourcePost = `urn:li:${type}:101`;
	const urn = `urn:li:comment:(${type}:101,${id})`;
	const root = options.root ? `urn:li:comment:(${type}:101,${options.root})` : urn;
	return element({
		viewTrackingSpecs: {
			viewName: '',
			trackingScope: [
				{
					breadcrumb: crumb('COMMENT_SERVED', {
						commentUrn: urn,
						rootCommentUrn: root,
						commenterUrn: member,
						level: options.root ? 2 : 1,
						totalReplies: options.replies ?? 0,
						updateUrn: sourcePost,
					}),
				},
			],
		},
		children: tracked('comment-container', [
			tracked(
				options.root ? 'reply-actor-description' : 'comment-actor-description',
				element({ textProps: { children: ['Same mutable display name'] } }),
			),
			tracked(
				options.root ? 'comment-reply-commentary' : 'comment-commentary',
				element({ textProps: { children: [options.text ?? 'Example comment'] } }),
			),
			tracked(
				'comment-control-menu',
				element({
					triggers: [
						{
							action: {
								actions: [
									{
										value: {
											requestId: 'com.linkedin.sdui.requests.comments.commentControlMenuRequest',
											requestedArguments: {
												payload: { commentUrn: { commentId: id, thread: sourcePost } },
											},
										},
									},
								],
							},
						},
					],
				}),
			),
		]),
	});
}
export function commentsPage(
	comments: unknown[],
	options: {
		total?: number | null;
		hidden?: boolean;
		next?: unknown;
		threadType?: 'activity' | 'ugcPost';
	} = {},
) {
	const post = `urn:li:${options.threadType ?? 'activity'}:101`;
	return encode([
		[
			element({
				modelStates: [
					state('page-size', 4),
					state(`hasHiddenFilteredComments-${post}`, options.hidden ?? false, 'booleanValue'),
				],
			}),
		],
		options.next ?? null,
		comments.map((c, i) => [`record-${i}`, c]),
		{
			actions:
				options.total === null
					? []
					: [
							{
								$type: 'proto.sdui.actions.core.SetState',
								value: { state: state(`commentCount-${post}`, options.total ?? comments.length) },
							},
						],
		},
	]);
}
export function personCard(id: string, canonical = id) {
	return element({
		viewTrackingSpecs: {
			viewName: 'feed-carousel-update',
			trackingScope: [
				{
					breadcrumb: crumb('FEED_UPDATE_SERVED', {
						updateUrn: `urn:li:activity:${id}`,
						isSponsored: false,
					}),
				},
			],
		},
		children: [
			tracked(
				'feed-actor',
				element({
					triggers: [
						{
							action: {
								actions: [
									{
										value: {
											screenId: 'com.linkedin.sdui.flagshipnav.profile.Profile',
											requestedArguments: { payload: { vieweeProfileId: 'PROFILE_A' } },
										},
									},
								],
							},
						},
					],
				}),
			),
			tracked('feed-commentary', element({ textProps: { children: ['Example post'] } })),
			element({
				collection: {
					updateKey: {
						items: [
							{ feedUpdateUrn: { updateUrnActivityUrn: { activityUrn: { activityId: id } } } },
						],
					},
					threadUrn: { threadUrnActivityThreadUrn: { activityUrn: { activityId: canonical } } },
				},
			}),
		],
	});
}
export function personPage(cards: unknown[] = [personCard('101')]) {
	return encode(
		tracked(
			'profile-card-recent-activity',
			cards.length ? cards : tracked('profile-activity-empty-state', element({})),
		),
	);
}

export function replyControl(rootId = '501', token = 'reply-cursor') {
	const parent = { commentId: rootId, thread: post };
	return tracked(
		'comment-reply-see-previous',
		element({
			triggers: [
				{
					action: {
						actions: [
							{
								value: {
									requestId: FETCH_REPLIES,
									requestedArguments: {
										requestedStateKeys: [],
										requestMetadata: {},
										payload: {
											pageToken: token,
											collection: {
												threadUrn: { threadUrnCommentThreadUrn: { commentUrn: parent } },
												parentThreadUrn: thread,
												parentCommentUrn: parent,
											},
										},
									},
								},
							},
						],
					},
				},
			],
		}),
	);
}

export function replyPage(records: unknown[], next?: unknown) {
	return encode({
		states: [],
		response: {
			errors: [],
			completionAction: {
				actions: [
					{
						$type: 'proto.sdui.actions.core.UpsertToCollection',
						value: { components: records.map((item, i) => ({ semanticId: `reply-${i}`, item })) },
					},
					...(next
						? [
								{
									$type: 'proto.sdui.actions.core.ReplaceComponent',
									value: { content: { newComponent: next } },
								},
							]
						: []),
				],
			},
		},
	});
}
