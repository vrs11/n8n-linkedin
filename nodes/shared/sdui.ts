import { Flight, isObject } from '../LinkedInFeed/lib/flight';
import type { Data } from '../LinkedInFeed/lib/flight';
import { LinkedInFeedError } from '../LinkedInFeed/lib/types';
import { objects } from '../LinkedInFeed/lib/parser';

export function changed(): never {
	throw new LinkedInFeedError('LinkedIn returned an unsupported or inconsistent read layout.');
}

/** Read metadata attached to this component, never an arbitrary descendant's identity. */
export function breadcrumbs(flight: Flight, props: Data, type: string): Data[] {
	const specs = flight.resolve(props.viewTrackingSpecs);
	const scopes = isObject(specs) ? flight.resolve(specs.trackingScope) : null;
	if (!Array.isArray(scopes)) return [];
	const result: Data[] = [];
	for (const scopeRef of scopes) {
		const scope = flight.resolve(scopeRef);
		const crumb = isObject(scope) ? flight.resolve(scope.breadcrumb) : null;
		if (!isObject(crumb) || crumb.breadcrumbType !== type) continue;
		const content = flight.resolve(crumb.content);
		const bytes = isObject(content) ? flight.resolve(content.data) : null;
		if (
			!Array.isArray(bytes) ||
			bytes.length > 65536 ||
			!bytes.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)
		)
			return changed();
		try {
			const parsed: unknown = JSON.parse(
				new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes)),
			);
			if (!isObject(parsed)) return changed();
			result.push(parsed);
		} catch {
			return changed();
		}
	}
	return result;
}

export function navigationProfileIds(flight: Flight, source: unknown): Set<string> {
	const ids = new Set<string>();
	for (const node of objects(flight, source, true)) {
		if (node.screenId !== 'com.linkedin.sdui.flagshipnav.profile.Profile') continue;
		const args = flight.resolve(node.requestedArguments);
		const payload = isObject(args) ? flight.resolve(args.payload) : null;
		if (
			isObject(payload) &&
			typeof payload.vieweeProfileId === 'string' &&
			/^[A-Za-z0-9_-]{6,128}$/.test(payload.vieweeProfileId)
		)
			ids.add(`urn:li:fsd_profile:${payload.vieweeProfileId}`);
	}
	return ids;
}
