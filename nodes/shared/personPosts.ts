import { Flight } from '../LinkedInFeed/lib/flight';
import {
	commentIdentity,
	initialText,
	initialValue,
	media,
	regions,
	stateValues,
} from '../LinkedInFeed/lib/parser';
import type { FeedPost } from '../LinkedInFeed/lib/types';
import { LinkedInFeedError, positiveInteger } from '../LinkedInFeed/lib/types';
import { resolveProfile } from './identity';
import type { LinkedInReadClient } from './read';
import { breadcrumbs, changed, navigationProfileIds } from './sdui';

export const PROFILE_ACTIVITY = 'com.linkedin.sdui.generated.profile.dsl.impl.profileCardsActivity';
export interface PersonPost extends FeedPost {
	targetProfileUrn: string;
	targetMemberUrn: string;
	isRepost: boolean;
	author: FeedPost['author'] & { profileUrn: string | null };
}

export function personPostLimit(value: unknown): number {
	const limit = positiveInteger(value, 'Limit');
	if (limit > 10) throw new LinkedInFeedError('Limit must be between 1 and 10.');
	return limit;
}

export function parsePersonPosts(
	bytes: Buffer,
	target: { profileUrn: string; memberUrn: string },
	limit: number,
): PersonPost[] {
	const flight = new Flight(bytes);
	const root = flight.root();
	const activity = regions(flight, root, 'profile-card-recent-activity');
	if (activity.length !== 1) return changed();
	const cards = regions(flight, activity[0], 'feed-carousel-update');
	if (!cards.length && !regions(flight, activity[0], 'profile-activity-empty-state').length)
		return changed();
	const states = stateValues(flight, root);
	const result: PersonPost[] = [];
	const seen = new Set<string>();
	for (const card of cards) {
		const identities = breadcrumbs(flight, card, 'FEED_UPDATE_SERVED');
		const identity = identities[0];
		if (
			!identity ||
			identities.some(
				(v) => v.updateUrn !== identity.updateUrn || v.isSponsored !== identity.isSponsored,
			) ||
			typeof identity.updateUrn !== 'string' ||
			!/^urn:li:activity:[1-9]\d{0,19}$/.test(identity.updateUrn) ||
			typeof identity.isSponsored !== 'boolean'
		)
			return changed();
		if (identity.isSponsored) continue;
		const surrounding = identity.updateUrn;
		const urn = commentIdentity(flight, card, surrounding);
		if (!urn) return changed();
		const actors = regions(flight, card, 'feed-actor');
		const owners = [...actors, ...regions(flight, card, 'feed-header')];
		if (
			!actors.length ||
			!owners.some((owner) => navigationProfileIds(flight, owner).has(target.profileUrn))
		)
			return changed();
		const authorIds = navigationProfileIds(flight, actors[0]);
		if (authorIds.size > 1) return changed();
		if (seen.has(urn)) continue;
		seen.add(urn);
		const count = (prefix: string): number | null => {
			const v = initialValue(
				states.get(`${prefix}-${urn}`) ?? states.get(`${prefix}-${surrounding}`),
				states,
			);
			return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
		};
		result.push({
			targetProfileUrn: target.profileUrn,
			targetMemberUrn: target.memberUrn,
			urn,
			...(urn !== surrounding ? { feedActivityUrn: surrounding } : {}),
			url: `https://www.linkedin.com/feed/update/${urn}/`,
			text: initialText(flight, regions(flight, card, 'feed-commentary')),
			author: { profileUrn: [...authorIds][0] ?? null, name: null, url: null, headline: null },
			publication: {
				publishedAt: null,
				label: initialText(flight, regions(flight, card, 'feed-actor-sub-description')) || null,
			},
			media: media(flight, card),
			engagement: {
				reactions: count('reactionsCount'),
				comments: count('commentCount'),
				reposts: count('repostCount'),
			},
			isRepost: regions(flight, card, 'feed-header').length > 0,
		});
		if (result.length === limit) break;
	}
	return result;
}

export async function getPersonPosts(
	client: LinkedInReadClient,
	profile: string,
	limit: number,
): Promise<PersonPost[]> {
	const target = await resolveProfile(client, profile);
	const bytes = await client.request(
		`/flagship-web/rsc-action/actions/component?sduiid=${PROFILE_ACTIVITY}`,
		'POST',
		{
			componentId: PROFILE_ACTIVITY,
			clientArguments: {
				payload: { isSelfView: false, vanityName: target.locator, usesActivityDeliverySlot: true },
				states: [],
				requestMetadata: { $type: 'proto.sdui.common.RequestMetadata' },
				screenId: 'com.linkedin.sdui.flagshipnav.home.Home',
				knownTemplateIds: [],
			},
		},
	);
	client.active();
	// The resolver's ID is authoritative. Content must independently contain that permanent profile ID.
	return parsePersonPosts(bytes, target, limit);
}
