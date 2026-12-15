import { Flight, elementProps, isObject } from '../LinkedInFeed/lib/flight';
import type { Data } from '../LinkedInFeed/lib/flight';
import {
	initialText,
	initialValue,
	objects,
	regions,
	semanticName,
	stateValues,
} from '../LinkedInFeed/lib/parser';
import { actorUrn, memberUrn, viewerIdentity } from './identity';
import type { LinkedInReadClient } from './read';
import { breadcrumbs, changed, dataOnly, typedThread } from './sdui';

export const COMMENTS_PAGER = 'com.linkedin.sdui.pagers.feed.pagedComments';
export const RECENT_COMMENTS = 'CommentSortOrder_REVERSE_CHRONOLOGICAL';
export const FETCH_REPLIES = 'com.linkedin.sdui.feed.update.comments.fetchReplies';
const DETAIL = 'com.linkedin.sdui.flagshipnav.feed.UpdateDetail';
export type CommentScope = 'all' | 'topLevel';
export interface ReadComment {
	commentUrn: string;
	commentId: string;
	threadUrn: string;
	rootCommentUrn: string;
	isReply: boolean;
	text: string;
	author: { actorUrn: string | null; memberUrn: string | null };
	publication: { publishedAt: null; label: null };
}
interface CommentRecord extends ReadComment {
	totalReplies: number | null;
}
export interface CommentPage {
	comments: CommentRecord[];
	next: Data | null;
	states: Map<string, unknown>;
	total: number | null;
	hidden: boolean | null;
	unidentified: boolean;
	replies: Data[];
}

function identity(value: unknown): { thread: string; id: string } | null {
	const match =
		typeof value === 'string'
			? /^urn:li:comment:\((activity|ugcPost):([1-9]\d{0,19}),([1-9]\d{0,19})\)$/.exec(value)
			: null;
	return match ? { thread: `urn:li:${match[1]}:${match[2]}`, id: match[3] } : null;
}

function pager(value: unknown, post: string): Data {
	if (
		!isObject(value) ||
		value.pagerId !== COMMENTS_PAGER ||
		!isObject(value.requestedArguments) ||
		!isObject(value.requestedArguments.payload) ||
		typedThread(value.requestedArguments.payload.threadUrn) !== post ||
		value.requestedArguments.payload.sortOrder !== RECENT_COMMENTS
	)
		return changed();
	return value;
}

export function detailRequest(post: string): Data {
	return {
		screenId: DETAIL,
		requestedArguments: {
			payload: { postSlugOrUrn: post },
			states: [],
			requestMetadata: { $type: 'proto.sdui.common.RequestMetadata' },
			screenId: '',
			knownTemplateIds: [],
		},
	};
}

export function commentBootstrap(
	bytes: Buffer,
	post: string,
): { next: Data; states: Map<string, unknown> } {
	const flight = new Flight(bytes);
	const root = flight.root();
	const candidates: Data[] = [];
	const controls = [
		...regions(flight, root, 'comment-sort-toggle-recent'),
		...regions(flight, root, 'comment-sort-toggle'),
	];
	for (const control of controls)
		for (const node of objects(flight, control, true)) {
			if (
				node.pagerId !== COMMENTS_PAGER ||
				!isObject(node.requestedArguments) ||
				!isObject(node.requestedArguments.payload)
			)
				continue;
			if (
				typedThread(node.requestedArguments.payload.threadUrn) !== post ||
				node.requestedArguments.payload.sortOrder !== RECENT_COMMENTS
			)
				continue;
			const selected = dataOnly(flight, {
				$type: node.$type,
				pagerId: node.pagerId,
				requestedArguments: node.requestedArguments,
				trigger: node.trigger,
				retryCount: node.retryCount,
			});
			candidates.push(pager(selected, post));
		}
	if (!candidates.length) return changed();
	const unique = new Set(candidates.map((v) => JSON.stringify(v)));
	if (unique.size !== 1) return changed();
	return { next: candidates[0], states: stateValues(flight, root) };
}

export function commentsRequest(next: Data, states: Map<string, unknown>, post: string): Data {
	pager(next, post);
	const args = next.requestedArguments as Data;
	return {
		pagerId: COMMENTS_PAGER,
		clientArguments: {
			...args,
			states: serializeStates(args, states),
			screenId: DETAIL,
			knownTemplateIds: [],
		},
		paginationRequest: next,
	};
}

function serializeStates(args: Data, states: Map<string, unknown>): Data[] {
	const payload = args.payload as Data;
	const requested = args.requestedStateKeys;
	if (!Array.isArray(requested)) return changed();
	const serialized: Data[] = [];
	for (const node of requested) {
		if (
			!isObject(node) ||
			!isObject(node.key) ||
			!isObject(node.key.value) ||
			typeof node.key.value.id !== 'string'
		)
			return changed();
		const key = node.key.value.id;
		const value = initialValue(states.get(key), states);
		if (value === undefined) continue;
		const originalProtoCase =
			typeof value === 'string'
				? 'stringValue'
				: typeof value === 'boolean'
					? 'booleanValue'
					: typeof value === 'number' && Number.isSafeInteger(value)
						? 'intValue'
						: null;
		if (!originalProtoCase) return changed();
		const binding = Object.values(payload).find((v) => isObject(v) && v.key === key);
		serialized.push({
			key,
			namespace:
				isObject(binding) && typeof binding.namespace === 'string'
					? binding.namespace
					: 'MemoryNamespace',
			value,
			originalProtoCase,
			protoKey: { $type: 'proto.sdui.Key', value: { $case: 'id', id: key } },
		});
	}
	return serialized;
}

export function parseCommentPage(bytes: Buffer, post: string): CommentPage {
	const flight = new Flight(bytes);
	const root = flight.root();
	return parseCommentRoot(flight, root, post);
}

function parseCommentRoot(flight: Flight, root: unknown, post: string): CommentPage {
	if (!Array.isArray(root) || root.length < 4) return changed();
	const pairs = flight.resolve(root[2]);
	if (!Array.isArray(pairs)) return changed();
	const comments: CommentRecord[] = [];
	let unidentified = false;
	for (const pair of pairs) {
		if (!Array.isArray(pair) || pair.length !== 2) return changed();
		const props = elementProps(flight.resolve(pair[1]));
		if (!props) return changed();
		const first = [...objects(flight, pair[1])].map((v) => semanticName(flight, v)).find(Boolean);
		// Reply composers include optimistic comment templates and parent IDs. They are not records.
		if (first !== 'comment-container') continue;
		const crumbs = breadcrumbs(flight, props, 'COMMENT_SERVED');
		const crumb = crumbs[0];
		if (!crumb) {
			unidentified = true;
			continue;
		}
		if (
			crumbs.some((v) => v.commentUrn !== crumb.commentUrn || v.commenterUrn !== crumb.commenterUrn)
		)
			return changed();
		const id = identity(crumb.commentUrn);
		const rootId = identity(crumb.rootCommentUrn);
		if (!id || !rootId || id.thread !== post || rootId.thread !== post) return changed();
		if (!Number.isSafeInteger(crumb.level) || (crumb.level as number) < 1) return changed();
		const isReply = crumb.rootCommentUrn !== crumb.commentUrn;
		if (isReply !== (crumb.level as number) > 1) return changed();
		const authorId = memberUrn(crumb.commenterUrn);
		// Cross-check any declared menu identity in this record, without following reply/write templates.
		const menuIds = new Set<string>();
		for (const node of objects(flight, pair[1], true)) {
			if (
				node.requestId !== 'com.linkedin.sdui.requests.comments.commentControlMenuRequest' ||
				!isObject(node.requestedArguments) ||
				!isObject(node.requestedArguments.payload)
			)
				continue;
			const menu = node.requestedArguments.payload.commentUrn;
			if (isObject(menu) && menu.thread === post && typeof menu.commentId === 'string')
				menuIds.add(menu.commentId);
		}
		if (menuIds.size && (menuIds.size !== 1 || !menuIds.has(id.id))) return changed();
		comments.push({
			commentUrn: crumb.commentUrn as string,
			commentId: id.id,
			threadUrn: post,
			rootCommentUrn: crumb.rootCommentUrn as string,
			isReply,
			text: initialText(
				flight,
				regions(flight, pair[1], isReply ? 'comment-reply-commentary' : 'comment-commentary'),
			),
			author: { actorUrn: actorUrn(crumb.commenterUrn), memberUrn: authorId },
			publication: { publishedAt: null, label: null },
			totalReplies:
				typeof crumb.totalReplies === 'number' &&
				Number.isSafeInteger(crumb.totalReplies) &&
				crumb.totalReplies >= 0
					? crumb.totalReplies
					: null,
		});
	}
	const states = stateValues(flight, root[0]);
	const updates = flight.resolve(root[3]);
	if (!isObject(updates) || !Array.isArray(updates.actions)) return changed();
	// Read only response metadata needed to establish coverage. Never execute returned actions.
	for (const ref of updates.actions) {
		const action = flight.resolve(ref);
		if (
			!isObject(action) ||
			action.$type !== 'proto.sdui.actions.core.SetState' ||
			!isObject(action.value) ||
			!isObject(action.value.state)
		)
			continue;
		const state = action.value.state;
		const keys = [...objects(flight, state.key, true)].filter((v) => typeof v.id === 'string');
		const tagged = flight.resolve(state.value);
		if (
			keys.length === 1 &&
			isObject(tagged) &&
			typeof tagged.$case === 'string' &&
			['intValue', 'booleanValue', 'stringValue'].includes(tagged.$case)
		)
			states.set(keys[0].id as string, tagged[tagged.$case]);
	}
	const total = initialValue(states.get(`commentCount-${post}`), states);
	const hidden = initialValue(states.get(`hasHiddenFilteredComments-${post}`), states);
	let continuation = flight.resolve(root[1]);
	if (typeof continuation === 'string' && continuation) {
		try {
			continuation = JSON.parse(continuation);
		} catch {
			return changed();
		}
	}
	return {
		comments,
		states,
		total: typeof total === 'number' && Number.isSafeInteger(total) && total >= 0 ? total : null,
		hidden: typeof hidden === 'boolean' ? hidden : null,
		unidentified,
		replies: replyDefinitions(flight, root[2], post),
		next:
			continuation === undefined || continuation === null || continuation === ''
				? null
				: pager(dataOnly(flight, continuation), post),
	};
}

function replyRoot(request: Data, post: string): string {
	const args = request.requestedArguments;
	const payload = isObject(args) ? args.payload : null;
	const collection = isObject(payload) ? payload.collection : null;
	const parent = isObject(collection) ? collection.parentCommentUrn : null;
	if (
		request.requestId !== FETCH_REPLIES ||
		!isObject(collection) ||
		typedThread(collection.parentThreadUrn) !== post ||
		!isObject(parent) ||
		parent.thread !== post ||
		typeof parent.commentId !== 'string' ||
		!/^[1-9]\d{0,19}$/.test(parent.commentId)
	)
		return changed();
	const child = isObject(collection.threadUrn)
		? collection.threadUrn.threadUrnCommentThreadUrn
		: null;
	const childId = isObject(child) ? child.commentUrn : null;
	if (!isObject(childId) || childId.commentId !== parent.commentId || childId.thread !== post)
		return changed();
	return `urn:li:comment:(${post.slice('urn:li:'.length)},${parent.commentId})`;
}

function replyDefinitions(flight: Flight, source: unknown, post: string): Data[] {
	const result = new Map<string, Data>();
	for (const name of ['comment-reply-see-previous', 'comment-reply-see-more']) {
		for (const control of regions(flight, source, name))
			for (const node of objects(flight, control, true)) {
				if (node.requestId !== FETCH_REPLIES) continue;
				const request = dataOnly(flight, {
					requestId: node.requestId,
					requestedArguments: node.requestedArguments,
				});
				if (!isObject(request)) return changed();
				replyRoot(request, post);
				result.set(JSON.stringify(request), request);
			}
	}
	return [...result.values()];
}

export function repliesRequest(request: Data, states: Map<string, unknown>, post: string): Data {
	replyRoot(request, post);
	const args = request.requestedArguments as Data;
	const serialized = serializeStates(args, states);
	return {
		requestId: FETCH_REPLIES,
		serverRequest: {
			requestId: FETCH_REPLIES,
			requestedArguments: args,
			isStreaming: false,
			isApfcEnabled: true,
		},
		requestedArguments: { ...args, states: serialized, screenId: DETAIL, knownTemplateIds: [] },
		states: serialized,
	};
}

export function parseReplyPage(bytes: Buffer, post: string, rootComment: string): CommentPage {
	const flight = new Flight(bytes);
	const root = flight.root();
	const response = isObject(root) ? flight.resolve(root.response) : null;
	if (
		!isObject(root) ||
		!isObject(response) ||
		!Array.isArray(response.errors) ||
		response.errors.length
	)
		return changed();
	const completion = flight.resolve(response.completionAction);
	if (!isObject(completion) || !Array.isArray(completion.actions)) return changed();
	const pairs: unknown[] = [];
	const replacements: unknown[] = [];
	for (const actionRef of completion.actions) {
		const action = flight.resolve(actionRef);
		if (!isObject(action) || !isObject(action.value)) continue;
		if (action.$type === 'proto.sdui.actions.core.UpsertToCollection') {
			const components = flight.resolve(action.value.components);
			if (!Array.isArray(components)) return changed();
			for (const itemRef of components) {
				const item = flight.resolve(itemRef);
				if (!isObject(item) || !Object.hasOwn(item, 'item')) return changed();
				pairs.push([item.semanticId ?? '', item.item]);
			}
		}
		if (
			action.$type === 'proto.sdui.actions.core.ReplaceComponent' &&
			isObject(action.value.content)
		)
			replacements.push(action.value.content.newComponent);
	}
	if (!pairs.length) return changed();
	const page = parseCommentRoot(
		flight,
		[
			[['$', 'div', null, { modelStates: root.states }]],
			null,
			pairs,
			{ actions: completion.actions },
		],
		post,
	);
	if (page.comments.some((c) => !c.isReply || c.rootCommentUrn !== rootComment)) return changed();
	page.replies.push(...replyDefinitions(flight, replacements, post));
	return page;
}

export interface OwnCommentResult {
	postUrn: string;
	viewerMemberUrn: string;
	scope: CommentScope;
	hasCommented: boolean | null;
	status: 'commented' | 'notCommented' | 'unknown';
	checkedCompletely: boolean;
	complete: boolean;
	comments: ReadComment[];
	matchedCommentId: string | null;
	commentsScanned: number;
	pagesRead: number;
	reason: string;
}

export async function readOwnComments(
	client: LinkedInReadClient,
	post: string,
	scope: CommentScope,
	existenceOnly: boolean,
): Promise<OwnCommentResult> {
	const viewer = viewerIdentity(await client.json('/voyager/api/me'));
	const bootstrap = commentBootstrap(
		await client.request(`/flagship-web/feed/update/${post}/`, 'POST', detailRequest(post)),
		post,
	);
	const all = new Map<string, CommentRecord>();
	let next: Data | null = bootstrap.next;
	const states = bootstrap.states;
	const cursors = new Set<string>();
	const pendingReplies = new Map<string, Data>();
	let pages = 0,
		hidden: boolean | null = null,
		total: number | null = null;
	let unidentified = false,
		stableCount = true,
		reason = 'incomplete_comments';
	const result = (complete: boolean): OwnCommentResult => {
		const relevant = [...all.values()].filter((c) => scope === 'all' || !c.isReply);
		const own = relevant.filter((c) => c.author.memberUrn === viewer.memberUrn);
		const yes = own.length > 0;
		return {
			postUrn: post,
			viewerMemberUrn: viewer.memberUrn,
			scope,
			hasCommented: yes ? true : complete ? false : null,
			status: yes ? 'commented' : complete ? 'notCommented' : 'unknown',
			checkedCompletely: complete,
			complete,
			comments: existenceOnly
				? []
				: own.map((c) => ({
						commentUrn: c.commentUrn,
						commentId: c.commentId,
						threadUrn: c.threadUrn,
						rootCommentUrn: c.rootCommentUrn,
						isReply: c.isReply,
						text: c.text,
						author: c.author,
						publication: c.publication,
					})),
			matchedCommentId: own[0]?.commentId ?? null,
			commentsScanned: all.size,
			pagesRead: pages,
			reason: yes ? 'own_comment_found' : complete ? 'accessible_scope_exhausted' : reason,
		};
	};
	const merge = (page: CommentPage): void => {
		for (const [k, v] of page.states) states.set(k, v);
		unidentified ||= page.unidentified;
		for (const request of page.replies) pendingReplies.set(JSON.stringify(request), request);
		for (const c of page.comments) {
			const prior = all.get(c.commentUrn);
			if (
				prior &&
				(prior.author.actorUrn !== c.author.actorUrn || prior.rootCommentUrn !== c.rootCommentUrn)
			)
				return changed();
			all.set(c.commentUrn, c);
		}
	};
	const foundOwn = () =>
		[...all.values()].some(
			(c) => (scope === 'all' || !c.isReply) && c.author.memberUrn === viewer.memberUrn,
		);
	while (next && pages < client.options.maxPages) {
		client.active();
		const request = commentsRequest(next, states, post);
		const cursor = JSON.stringify(request);
		if (cursors.has(cursor)) {
			reason = 'repeated_cursor';
			return result(false);
		}
		cursors.add(cursor);
		const page = parseCommentPage(
			await client.request(
				`/flagship-web/rsc-action/actions/pagination?sduiid=${COMMENTS_PAGER}`,
				'POST',
				request,
			),
			post,
		);
		pages++;
		merge(page);
		if (total !== null && page.total !== null && total !== page.total) stableCount = false;
		if (page.total !== null) total = page.total;
		hidden = page.hidden;
		next = page.next;
		if (existenceOnly && foundOwn()) return result(false);
	}
	if (next) {
		reason = 'maximum_pages';
		return result(false);
	}
	if (scope === 'all')
		for (const [key, request] of pendingReplies) {
			pendingReplies.delete(key);
			const rootId = replyRoot(request, post);
			const parent = all.get(rootId);
			if (!parent || parent.totalReplies === null) {
				unidentified = true;
				continue;
			}
			if (
				[...all.values()].filter((c) => c.isReply && c.rootCommentUrn === rootId).length >=
				parent.totalReplies
			)
				continue;
			if (pages >= client.options.maxPages) {
				reason = 'maximum_pages';
				return result(false);
			}
			client.active();
			const body = repliesRequest(request, states, post);
			const cursor = `replies:${JSON.stringify(body)}`;
			if (cursors.has(cursor)) {
				reason = 'repeated_cursor';
				return result(false);
			}
			cursors.add(cursor);
			const page = parseReplyPage(
				await client.request(
					`/flagship-web/rsc-action/actions/server-request?sduiid=${FETCH_REPLIES}`,
					'POST',
					body,
				),
				post,
				rootId,
			);
			pages++;
			merge(page);
			if (page.hidden === true) hidden = true;
			if (existenceOnly && foundOwn()) return result(false);
		}
	const records = [...all.values()];
	const roots = records.filter((c) => !c.isReply);
	const relevant = scope === 'all' ? records : roots;
	const unknownIds = relevant.some((c) => c.author.actorUrn === null);
	const replyCount = roots.reduce((n, c) => n + (c.totalReplies ?? 0), 0);
	const repliesCovered =
		roots.every(
			(c) =>
				c.totalReplies !== null &&
				records.filter((r) => r.isReply && r.rootCommentUrn === c.commentUrn).length ===
					c.totalReplies,
		) && records.every((c) => !c.isReply || roots.some((r) => r.commentUrn === c.rootCommentUrn));
	const countCovered =
		total !== null &&
		(scope === 'all'
			? records.length === total && repliesCovered
			: roots.every((c) => c.totalReplies !== null) && roots.length + replyCount === total);
	const complete = !unidentified && !unknownIds && stableCount && hidden === false && countCovered;
	if (unknownIds || unidentified) reason = 'unresolved_comment_identity';
	else if (hidden !== false) reason = 'hidden_or_unverified_comments';
	else if (!stableCount) reason = 'thread_changed_during_collection';
	else if (!countCovered) reason = 'unloaded_comments_or_replies';
	return result(complete);
}
