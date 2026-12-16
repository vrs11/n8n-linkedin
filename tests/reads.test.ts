import { describe, expect, it, vi } from 'vitest';
import { LinkedInReadClient, readOptions } from '../nodes/shared/read';
import { profileUrn } from '../nodes/shared/identity';
import { getPersonPosts, parsePersonPosts, personPostLimit } from '../nodes/shared/personPosts';
import { credentials, response } from './fixtures';
import { personCard, personPage, post, profile, profileResponse } from './read-fixtures';

describe('permanent identity and person posts', () => {
	it.each([
		'Example Person',
		'mutable-alias',
		'https://www.linkedin.com/in/example/',
		'urn:li:member:17',
		undefined,
	])('rejects non-profile entity input %j', (input) =>
		expect(() => profileUrn(input)).toThrow('permanent'),
	);
	it.each([0, 11, 1.5, '10', null])('rejects out-of-range limit %j', (value) =>
		expect(() => personPostLimit(value)).toThrow(),
	);
	it('resolves a current locator from the permanent ID and does not expose it', async () => {
		const request = vi
			.fn()
			.mockResolvedValueOnce(response(Buffer.from(JSON.stringify(profileResponse))))
			.mockResolvedValueOnce(response(personPage()));
		const posts = await getPersonPosts(
			new LinkedInReadClient(request, credentials, readOptions({})),
			profile,
			1,
		);
		expect(request.mock.calls[0][0].url).toContain(encodeURIComponent(profile));
		expect(JSON.parse(request.mock.calls[1][0].body).clientArguments.payload.vanityName).toBe(
			'fresh-request-locator',
		);
		expect(posts[0]).toMatchObject({
			targetProfileUrn: profile,
			urn: post,
			author: { profileUrn: profile },
		});
		expect(JSON.stringify(posts)).not.toContain('fresh-request-locator');
	});
	it('rejects an ID resolver mismatch without requesting activity', async () => {
		const request = vi.fn().mockResolvedValue(
			response(
				Buffer.from(
					JSON.stringify({
						data: { ...profileResponse.data, entityUrn: 'urn:li:fsd_profile:OTHER_ID' },
					}),
				),
			),
		);
		await expect(
			getPersonPosts(new LinkedInReadClient(request, credentials, readOptions({})), profile, 1),
		).rejects.toThrow('different');
		expect(request).toHaveBeenCalledTimes(1);
	});
	it('deduplicates canonical repost threads before applying the output cap', () => {
		const posts = parsePersonPosts(
			personPage([personCard('101'), personCard('102', '101'), personCard('103')]),
			{ profileUrn: profile, memberUrn: 'urn:li:member:23' },
			10,
		);
		expect(posts.map((p) => p.urn)).toEqual([post, 'urn:li:activity:103']);
	});
	it('recognizes explicit empty activity and rejects unrecognized layouts', () => {
		expect(
			parsePersonPosts(personPage([]), { profileUrn: profile, memberUrn: 'urn:li:member:23' }, 10),
		).toEqual([]);
		expect(() =>
			parsePersonPosts(
				Buffer.from('0:null\n'),
				{ profileUrn: profile, memberUrn: 'urn:li:member:23' },
				10,
			),
		).toThrow();
	});
});
