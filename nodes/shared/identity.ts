import { isObject } from '../LinkedInFeed/lib/flight';
import { LinkedInFeedError } from '../LinkedInFeed/lib/types';
import type { LinkedInReadClient } from './read';

export function memberUrn(value: unknown): string | null {
	return typeof value === 'string' && /^urn:li:member:[1-9]\d{0,19}$/.test(value) ? value : null;
}

export function profileUrn(value: unknown): string {
	if (typeof value !== 'string' || !/^urn:li:fsd_profile:[A-Za-z0-9_-]{6,128}$/.test(value.trim()))
		throw new LinkedInFeedError(
			'Profile URN must be a permanent urn:li:fsd_profile ID, not a name, alias, or URL.',
		);
	return value.trim();
}

/** Dereference the authenticated viewer's mini profile, never a name or cached alias. */
export async function viewerIdentity(client: LinkedInReadClient) {
	const result = await client.json('/voyager/api/me');
	if (
		!isObject(result) ||
		!isObject(result.data) ||
		!Array.isArray(result.included) ||
		typeof result.data['*miniProfile'] !== 'string'
	)
		throw new LinkedInFeedError('LinkedIn did not identify the signed-in member.');
	const reference = result.data['*miniProfile'];
	const matches = result.included.filter((v) => isObject(v) && v.entityUrn === reference);
	const mini = matches[0];
	if (
		matches.length !== 1 ||
		!isObject(mini) ||
		!memberUrn(mini.objectUrn) ||
		typeof mini.publicIdentifier !== 'string' ||
		!/^[A-Za-z0-9_-]{1,200}$/.test(mini.publicIdentifier)
	)
		throw new LinkedInFeedError('LinkedIn did not identify the signed-in member.');
	return {
		memberUrn: memberUrn(mini.objectUrn)!,
		profileUrn: profileUrn(mini.dashEntityUrn),
		locator: mini.publicIdentifier,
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
