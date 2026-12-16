import { randomUUID } from 'node:crypto';
import { Flight, isObject } from '../LinkedInFeed/lib/flight';
import type { Data } from '../LinkedInFeed/lib/flight';
import {
	initialText,
	objects,
	regions,
	semanticName,
	stateValues,
} from '../LinkedInFeed/lib/parser';
import { LinkedInFeedError, positiveInteger } from '../LinkedInFeed/lib/types';
import { viewerIdentity } from './identity';
import type { LinkedInReadClient } from './read';
import { breadcrumbs, changed } from './sdui';

export const COMMENTS_PAGER = 'com.linkedin.sdui.pagers.profile.ActivityDetail';
const SCREEN = 'com.linkedin.sdui.flagshipnav.profile.ProfileRecentActivityComments';
const CONTENT = 'ProfileActivityContentType_COMMENTS';
const FEED = 'FeedType_MEMBER_SHARES';
type Viewer = Awaited<ReturnType<typeof viewerIdentity>>;
interface Cursor extends Data {
	vanityName: string;
	contentType: typeof CONTENT;
	feedType: typeof FEED;
	boostableOnly: false;
	collectionReferenceId: string;
	startIndex: number;
	count: number;
	token?: string;
}
export interface MyComment {
	commentUrn: string;
	commentId: string;
	postUrn: string;
	postUrl: string;
	rootCommentUrn: string;
	isReply: boolean;
	text: string;
	author: { memberUrn: string; profileUrn: string };
}

function identity(value: unknown) {
	const match =
		typeof value === 'string'
			? /^urn:li:comment:\((activity|ugcPost):([1-9]\d{0,19}),([1-9]\d{0,19})\)$/.exec(value)
			: null;
	if (!match) return changed();
	return { postUrn: `urn:li:${match[1]}:${match[2]}`, commentId: match[3] };
}

/** The activity card's selected comment, excluding parent context in reply cards. */
function selectedComment(flight: Flight, card: unknown): string {
	const ids = new Set<string>();
	for (const node of objects(flight, card, true)) {
		const prioritized = flight.resolve(node.prioritizedComment);
		if (prioritized === null || prioritized === undefined) continue;
		if (
			!isObject(prioritized) ||
			typeof prioritized.thread !== 'string' ||
			!/^urn:li:(?:activity|ugcPost):[1-9]\d{0,19}$/.test(prioritized.thread) ||
			!(
				typeof prioritized.commentId === 'string' ||
				(typeof prioritized.commentId === 'number' && Number.isSafeInteger(prioritized.commentId))
			) ||
			!/^[1-9]\d{0,19}$/.test(String(prioritized.commentId))
		)
			return changed();
		ids.add(`urn:li:comment:(${prioritized.thread.slice(7)},${prioritized.commentId})`);
	}
	if (ids.size !== 1) return changed();
	return [...ids][0];
}

function nextCursor(flight: Flight, source: unknown, previous: Cursor): Cursor | null {
	let value = flight.resolve(source);
	if (value === null || value === undefined || value === '') return null;
	if (typeof value === 'string') {
		try {
			value = JSON.parse(value);
		} catch {
			return changed();
		}
	}
	if (!isObject(value) || value.pagerId !== COMMENTS_PAGER || !isObject(value.requestedArguments))
		return changed();
	const p = value.requestedArguments.payload;
	if (p === null || p === undefined) return null;
	if (
		!isObject(p) ||
		p.vanityName !== previous.vanityName ||
		p.contentType !== CONTENT ||
		p.feedType !== FEED ||
		p.boostableOnly !== false ||
		p.collectionReferenceId !== previous.collectionReferenceId ||
		!Number.isSafeInteger(p.startIndex) ||
		(p.startIndex as number) <= previous.startIndex ||
		!Number.isSafeInteger(p.count) ||
		(p.count as number) < 1 ||
		(p.count as number) > 100 ||
		typeof p.token !== 'string' ||
		!p.token ||
		p.token.length > 65536
	)
		return changed();
	// Copy only the captured read payload. UI actions and arbitrary response keys are never sent.
	return {
		vanityName: previous.vanityName,
		contentType: CONTENT,
		feedType: FEED,
		boostableOnly: false,
		collectionReferenceId: previous.collectionReferenceId,
		startIndex: p.startIndex as number,
		count: p.count as number,
		token: p.token,
	};
}

function commentText(flight: Flight, component: Data, states: Map<string, unknown>): string {
	const commentary = [
		...regions(flight, component, 'comment-commentary'),
		...regions(flight, component, 'comment-reply-commentary'),
	];
	if (!commentary.length) return changed();
	const direct = initialText(flight, commentary);
	if (direct) return direct;
	// Some responses bind the original text to an initial TextModel instead of inline spans.
	for (const region of commentary) {
		const textSources = [...objects(flight, region)].map((node) => node.textProps);
		for (const node of objects(flight, textSources)) {
			const stateKey = flight.resolve(node.stateKey);
			const key = isObject(stateKey) ? flight.resolve(stateKey.key) : null;
			const value = isObject(key) ? flight.resolve(key.value) : null;
			const model = isObject(value) && typeof value.id === 'string' ? states.get(value.id) : null;
			if (isObject(value) && typeof value.id === 'string') {
				if (!isObject(model) || typeof model.text !== 'string') return changed();
				return model.text.replace(/\r\n?/g, '\n').trim();
			}
		}
	}
	return '';
}

/** Parse only the selected comments embedded in the author's activity cards. No thread requests. */
export function parseMyCommentsPage(bytes: Buffer, viewer: Viewer, previous: Cursor) {
	const flight = new Flight(bytes);
	const root = flight.root();
	if (!Array.isArray(root) || root.length < 3) return changed();
	const cards = flight.resolve(root[2]);
	if (!Array.isArray(cards)) return changed();
	const states = stateValues(flight, root[0]);
	const comments: MyComment[] = [];
	const seen = new Set<string>();
	for (const entry of cards) {
		if (!Array.isArray(entry) || entry.length !== 2) return changed();
		const selectedUrn = selectedComment(flight, entry[1]);
		let selected = false;
		for (const component of objects(flight, entry[1])) {
			const served = breadcrumbs(flight, component, 'COMMENT_SERVED');
			if (!served.length) continue;
			let first: string | null = null;
			for (const child of objects(flight, component)) {
				first = semanticName(flight, child);
				if (first) break;
			}
			// Composer and control templates can repeat a real comment's tracking identity.
			if (first !== 'comment-container') continue;
			const crumb = served[0];
			if (
				served.some(
					(b) => b.commentUrn !== crumb.commentUrn || b.commenterUrn !== crumb.commenterUrn,
				)
			)
				return changed();
			if (crumb.commentUrn !== selectedUrn) continue;
			const parsed = identity(crumb.commentUrn);
			const parent = identity(crumb.rootCommentUrn);
			if (parent.postUrn !== parsed.postUrn || ![1, 2].includes(crumb.level as number))
				return changed();
			// Other authors can appear as parent context for a reply. Never include them as "my".
			if (crumb.commenterUrn !== viewer.memberUrn) continue;
			selected = true;
			if (seen.has(crumb.commentUrn as string)) continue;
			seen.add(crumb.commentUrn as string);
			comments.push({
				commentUrn: crumb.commentUrn as string,
				commentId: parsed.commentId,
				postUrn: parsed.postUrn,
				postUrl: `https://www.linkedin.com/feed/update/${parsed.postUrn}/`,
				rootCommentUrn: crumb.rootCommentUrn as string,
				isReply: crumb.level === 2,
				text: commentText(flight, component, states),
				author: { memberUrn: viewer.memberUrn, profileUrn: viewer.profileUrn },
			});
		}
		// A changed layout or a different author's feed must not look like an empty own feed.
		if (!selected) return changed();
	}
	return { comments, next: nextCursor(flight, root[1], previous) };
}

function request(cursor: Cursor) {
	const args = {
		$type: 'proto.sdui.actions.requests.RequestedArguments',
		requestedStateKeys: [],
		payload: cursor,
		requestMetadata: { $type: 'proto.sdui.common.RequestMetadata' },
	};
	return {
		pagerId: COMMENTS_PAGER,
		clientArguments: { ...args, states: [], screenId: SCREEN, knownTemplateIds: [] },
		paginationRequest: {
			$type: 'proto.sdui.actions.requests.PaginationRequest',
			pagerId: COMMENTS_PAGER,
			trigger: {
				$case: 'itemDistanceTrigger',
				itemDistanceTrigger: {
					$type: 'proto.sdui.actions.requests.ItemDistanceTrigger',
					preloadDistance: 5,
					preloadLength: 1500,
				},
			},
			retryCount: 1,
			requestedArguments: args,
		},
	};
}

export async function getMyComments(
	client: LinkedInReadClient,
	limit: number,
	maxPages = 100,
): Promise<MyComment[]> {
	positiveInteger(limit, 'Limit');
	positiveInteger(maxPages, 'Maximum Pages');
	const viewer = await viewerIdentity(client);
	let cursor: Cursor = {
		vanityName: viewer.locator,
		contentType: CONTENT,
		feedType: FEED,
		boostableOnly: false,
		collectionReferenceId: `n8n-my-comments-${randomUUID()}`,
		startIndex: 0,
		count: Math.min(limit, 20),
	};
	const result: MyComment[] = [];
	const seen = new Set<string>();
	for (let page = 0; page < maxPages; page++) {
		const bytes = await client.request(
			`/flagship-web/rsc-action/actions/pagination?sduiid=${COMMENTS_PAGER}`,
			'POST',
			request(cursor),
		);
		client.active();
		const parsed = parseMyCommentsPage(bytes, viewer, cursor);
		for (const comment of parsed.comments) {
			if (seen.has(comment.commentUrn)) continue;
			seen.add(comment.commentUrn);
			result.push(comment);
			if (result.length === limit) return result;
		}
		if (!parsed.next) return result;
		cursor = parsed.next;
	}
	throw new LinkedInFeedError(
		'Maximum Pages reached before the requested comments or feed end. Increase Maximum Pages or reduce Limit.',
	);
}
