import { element, tracked } from './fixtures';

export const profile = 'urn:li:fsd_profile:PROFILE_A';
export const post = 'urn:li:activity:101';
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
const crumb = (type: string, data: unknown) => ({
	breadcrumbType: type,
	content: { type: 'Buffer', data: [...Buffer.from(JSON.stringify(data))] },
});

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
