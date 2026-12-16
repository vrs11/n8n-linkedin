import { Flight, isObject } from '../../LinkedInFeed/lib/flight';
import { LinkedInFeedError, positiveInteger } from '../../LinkedInFeed/lib/types';
import type { SessionCredentials } from '../../LinkedInFeed/lib/types';
import { LinkedInSession } from '../../shared/session';
import type { HttpRequest } from '../../shared/session';

export const CREATE_REACTION = 'com.linkedin.sdui.reactions.create';
const ENDPOINT = `https://www.linkedin.com/flagship-web/rsc-action/actions/server-request?sduiid=${CREATE_REACTION}`;
export const UNKNOWN_OUTCOME =
	'LinkedIn did not confirm the Like. It may already have been applied. Check the post before retrying.';

export interface LikeOptions {
	postUrn: string;
	timeout: number;
}
export interface LikedPost {
	postUrn: string;
	postUrl: string;
	reactionType: 'LIKE';
	liked: true;
}

function postIdentity(value: unknown): { type: 'activity' | 'ugcPost'; id: string; urn: string } {
	const match =
		typeof value === 'string'
			? /^urn:li:(activity|ugcPost):([1-9]\d{0,19})$/.exec(value.trim())
			: null;
	if (!match)
		throw new LinkedInFeedError(
			'Post URN must be an activity URN or ugcPost URN returned by LinkedIn Feed. Share IDs cannot be substituted.',
		);
	return { type: match[1] as 'activity' | 'ugcPost', id: match[2], urn: match[0] };
}

export function likeOptions(postUrn: unknown, options: unknown): LikeOptions {
	const target = postIdentity(postUrn);
	if (!isObject(options))
		throw new LinkedInFeedError('Options must be a collection of named settings.');
	return {
		postUrn: target.urn,
		timeout: positiveInteger(
			options.timeout === undefined ? 25000 : options.timeout,
			'Request Timeout',
		),
	};
}

/** One direct reaction write; the typed thread is the target, independent of feed activity IDs. */
export function likeBody(postUrn: string) {
	const target = postIdentity(postUrn);
	const args = {
		$type: 'proto.sdui.actions.requests.RequestedArguments',
		requestedStateKeys: [],
		payload: {
			threadUrn:
				target.type === 'activity'
					? { threadUrnActivityThreadUrn: { activityUrn: { activityId: target.id } } }
					: {
							threadUrnUgcPostThreadUrn: {
								userGeneratedContentPostUrn: { userGeneratedContentId: target.id },
							},
						},
			reactionType: 'ReactionType_LIKE',
			reactionSource: 'Update',
		},
		requestMetadata: { $type: 'proto.sdui.common.RequestMetadata' },
	};
	return {
		requestId: CREATE_REACTION,
		serverRequest: { requestId: CREATE_REACTION, requestedArguments: args },
		states: [],
		requestedArguments: {
			...args,
			states: [],
			screenId: 'com.linkedin.sdui.flagshipnav.feed.UpdateDetail',
			knownTemplateIds: [],
		},
	};
}

/** Require the server's commit for this precise typed post, never an echoed optimistic state. */
export function confirmedLike(bytes: Buffer, postUrn: string): void {
	const expected = `reactionState-${postIdentity(postUrn).urn}`;
	const flight = new Flight(bytes);
	const root = flight.root();
	const response = isObject(root) ? flight.resolve(root.response) : null;
	const errors = isObject(response) ? flight.resolve(response.errors) : null;
	if (!isObject(response) || !Array.isArray(errors))
		throw new LinkedInFeedError(
			`LinkedIn returned an unsupported Like response. ${UNKNOWN_OUTCOME}`,
		);
	if (errors.length)
		throw new LinkedInFeedError(
			`LinkedIn reported ${errors.length} server error(s) for the Like. ${UNKNOWN_OUTCOME}`,
		);
	const completion = flight.resolve(response.completionAction);
	const actions = isObject(completion) ? flight.resolve(completion.actions) : null;
	if (!Array.isArray(actions))
		throw new LinkedInFeedError(`LinkedIn returned no Like completion actions. ${UNKNOWN_OUTCOME}`);
	let committed = false;
	for (const ref of actions) {
		const action = flight.resolve(ref);
		if (!isObject(action)) continue;
		const value = flight.resolve(action.value);
		if (!isObject(value)) continue;
		const toast = flight.resolve(value.presetToast);
		if (
			action.$type === 'proto.sdui.actions.core.ShowToast' &&
			isObject(toast) &&
			toast.category === 'ToastPresetCategory_ERROR'
		)
			throw new LinkedInFeedError(`LinkedIn reported Like submission failure. ${UNKNOWN_OUTCOME}`);
		if (
			!['proto.sdui.actions.core.CommitStates', 'proto.sdui.actions.core.RollbackStates'].includes(
				String(action.$type),
			)
		)
			continue;
		const keys = flight.resolve(value.keys);
		if (!Array.isArray(keys)) continue;
		for (const ref of keys) {
			const entry = flight.resolve(ref);
			const key = isObject(entry) ? flight.resolve(entry.key) : null;
			const id = isObject(key) ? flight.resolve(key.value) : null;
			if (!isObject(id) || id.$case !== 'id' || id.id !== expected) continue;
			if (action.$type === 'proto.sdui.actions.core.RollbackStates')
				throw new LinkedInFeedError(`LinkedIn rolled back the Like. ${UNKNOWN_OUTCOME}`);
			committed = true;
		}
	}
	if (!committed)
		throw new LinkedInFeedError(
			`LinkedIn did not commit the Like for the requested post. ${UNKNOWN_OUTCOME}`,
		);
}

function responseBody(response: unknown): { bytes: Buffer; status: number } {
	if (
		!isObject(response) ||
		!Number.isInteger(response.statusCode) ||
		!isObject(response.headers) ||
		(response.statusCode as number) < 100 ||
		(response.statusCode as number) > 599
	)
		throw new LinkedInFeedError(
			`LinkedIn returned an invalid HTTP response for the Like. ${UNKNOWN_OUTCOME}`,
		);
	const status = response.statusCode as number;
	if ([401, 403].includes(status) || (status >= 300 && status < 400))
		throw new LinkedInFeedError(
			`LinkedIn refused the Like request (HTTP ${status}). Check session credentials and posting permissions; the session may require sign-in or verification. ${UNKNOWN_OUTCOME}`,
		);
	if (status === 429)
		throw new LinkedInFeedError(
			`LinkedIn rate limited the Like request (HTTP 429). Wait before submitting again. ${UNKNOWN_OUTCOME}`,
		);
	if (status < 200 || status >= 300)
		throw new LinkedInFeedError(
			`LinkedIn Like request returned HTTP ${status}. ${UNKNOWN_OUTCOME}`,
		);
	const body = response.body;
	if (!Buffer.isBuffer(body) && typeof body !== 'string' && !(body instanceof Uint8Array))
		throw new LinkedInFeedError(
			`LinkedIn returned no readable Like response body (HTTP ${status}). ${UNKNOWN_OUTCOME}`,
		);
	const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
	const contentType = Object.entries(response.headers).find(
		([name]) => name.toLowerCase() === 'content-type',
	)?.[1];
	if (
		(typeof contentType === 'string' && /(?:text\/html|application\/xhtml)/i.test(contentType)) ||
		/^\s*<(?:!doctype|html)\b/i.test(bytes.subarray(0, 256).toString('utf8'))
	)
		throw new LinkedInFeedError(
			`LinkedIn returned HTML instead of a Like confirmation (HTTP ${status}). The session may require sign-in or verification. ${UNKNOWN_OUTCOME}`,
		);
	return { bytes, status };
}

function transportError(error: unknown, timeout: number): LinkedInFeedError {
	const supported = new Set([
		'ETIMEDOUT',
		'ESOCKETTIMEDOUT',
		'ECONNABORTED',
		'ECONNRESET',
		'ECONNREFUSED',
		'ENOTFOUND',
		'EAI_AGAIN',
		'ERR_CANCELED',
		'CERT_HAS_EXPIRED',
		'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
		'SELF_SIGNED_CERT_IN_CHAIN',
		'DEPTH_ZERO_SELF_SIGNED_CERT',
	]);
	const cause = isObject(error) && isObject(error.cause) ? error.cause : null;
	const code = [isObject(error) ? error.code : undefined, cause?.code].find(
		(value) => typeof value === 'string' && supported.has(value),
	);
	const reason = ['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ECONNABORTED'].includes(String(code))
		? `timed out after ${timeout} ms`
		: 'failed before a response was received';
	return new LinkedInFeedError(
		`LinkedIn Like request ${reason}${code ? ` (${code})` : ''}. ${UNKNOWN_OUTCOME}`,
	);
}

export async function likePost(
	http: HttpRequest,
	credentials: SessionCredentials,
	options: LikeOptions,
	signal?: AbortSignal,
): Promise<LikedPost> {
	const validated = likeOptions(options.postUrn, { timeout: options.timeout });
	const session = new LinkedInSession(http, credentials);
	if (signal?.aborted)
		throw new LinkedInFeedError('LinkedIn Like was cancelled before submission.');
	let response: unknown;
	try {
		response = await session.request(
			ENDPOINT,
			'POST',
			validated.timeout,
			signal,
			likeBody(validated.postUrn),
		);
	} catch (error) {
		if (error instanceof LinkedInFeedError) throw error;
		throw transportError(error, validated.timeout);
	}
	if (signal?.aborted)
		throw new LinkedInFeedError(
			`LinkedIn Like was cancelled while awaiting confirmation. ${UNKNOWN_OUTCOME}`,
		);
	const { bytes, status } = responseBody(response);
	try {
		confirmedLike(bytes, validated.postUrn);
	} catch (error) {
		const reason = error instanceof LinkedInFeedError ? error.message : UNKNOWN_OUTCOME;
		throw new LinkedInFeedError(
			`Could not confirm the LinkedIn Like (HTTP ${status}): ${reason}${reason.includes(UNKNOWN_OUTCOME) ? '' : ` ${UNKNOWN_OUTCOME}`}`,
		);
	}
	return {
		postUrn: validated.postUrn,
		postUrl: `https://www.linkedin.com/feed/update/${validated.postUrn}/`,
		reactionType: 'LIKE',
		liked: true,
	};
}
