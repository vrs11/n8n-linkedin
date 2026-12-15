import { isObject } from '../LinkedInFeed/lib/flight';
import { LinkedInFeedError } from '../LinkedInFeed/lib/types';
import type { LinkedInReadClient } from './read';

export function memberUrn(value: unknown): string | null {
	return typeof value === 'string' && /^urn:li:member:[1-9]\d{0,19}$/.test(value) ? value : null;
}

export function actorUrn(value: unknown): string | null {
	return typeof value === 'string' &&
		/^urn:li:(member|organization|organizationBrand):[1-9]\d{0,19}$/.test(value)
		? value
		: null;
}

export function profileUrn(value: unknown): string {
	if (typeof value !== 'string' || !/^urn:li:fsd_profile:[A-Za-z0-9_-]{6,128}$/.test(value.trim()))
		throw new LinkedInFeedError(
			'Profile URN must be a permanent urn:li:fsd_profile ID, not a name, alias, or URL.',
		);
	return value.trim();
}

export function postUrn(value: unknown): string {
	if (typeof value !== 'string' || !/^urn:li:(activity|ugcPost):[1-9]\d{0,19}$/.test(value.trim()))
		throw new LinkedInFeedError('Post URN must be a canonical activity or ugcPost URN.');
	return value.trim();
}

export function viewerIdentity(response: unknown): {
	memberUrn: string;
	profileUrn: string | null;
} {
	if (!isObject(response) || !isObject(response.data) || !Array.isArray(response.included))
		throw new LinkedInFeedError('LinkedIn did not supply the signed-in member identity.');
	const reference = response.data['*miniProfile'];
	const matches = response.included.filter(
		(item) => isObject(item) && item.entityUrn === reference,
	);
	const mini = matches.length === 1 ? matches[0] : null;
	const id = isObject(mini) ? memberUrn(mini.objectUrn) : null;
	if (!id || !isObject(mini))
		throw new LinkedInFeedError('LinkedIn did not identify the signed-in member by permanent ID.');
	return {
		memberUrn: id,
		profileUrn:
			typeof mini.dashEntityUrn === 'string' &&
			/^urn:li:fsd_profile:[A-Za-z0-9_-]+$/.test(mini.dashEntityUrn)
				? mini.dashEntityUrn
				: null,
	};
}

/** Resolve a fresh request locator by permanent ID, validating the authoritative entity association. */
export async function resolveProfile(client: LinkedInReadClient, urn: string) {
	const result = await client.json(
		`/voyager/api/identity/dash/profiles/${encodeURIComponent(urn)}`,
	);
	if (!isObject(result) || !isObject(result.data) || result.data.entityUrn !== urn)
		throw new LinkedInFeedError(
			'LinkedIn returned a different or unresolved permanent profile ID.',
		);
	const data = result.data;
	if (
		typeof data.publicIdentifier !== 'string' ||
		!/^[A-Za-z0-9_-]{1,200}$/.test(data.publicIdentifier)
	)
		throw new LinkedInFeedError(
			'LinkedIn did not supply the current request locator for that profile ID.',
		);
	const id = memberUrn(data.objectUrn);
	if (!id)
		throw new LinkedInFeedError(
			'LinkedIn did not associate the profile with a permanent member ID.',
		);
	return { profileUrn: urn, memberUrn: id, locator: data.publicIdentifier };
}
