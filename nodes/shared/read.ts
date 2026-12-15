import { setTimeout as wait } from 'node:timers/promises';
import { isObject } from '../LinkedInFeed/lib/flight';
import { retryDelay } from '../LinkedInFeed/lib/client';
import { LinkedInFeedError, positiveInteger } from '../LinkedInFeed/lib/types';
import type { SessionCredentials } from '../LinkedInFeed/lib/types';
import { LinkedInSession } from './session';
import type { HttpRequest } from './session';

export interface ReadOptions {
	timeout: number;
	maxPages: number;
	maxRetries: number;
}

export function readOptions(value: unknown): ReadOptions {
	if (!isObject(value)) throw new LinkedInFeedError('Options must be a collection.');
	const maxRetries = value.maxRetries === undefined ? 2 : value.maxRetries;
	if (
		typeof maxRetries !== 'number' ||
		!Number.isInteger(maxRetries) ||
		maxRetries < 0 ||
		maxRetries > 10
	)
		throw new LinkedInFeedError('Maximum Retries must be an integer from 0 to 10.');
	return {
		timeout: positiveInteger(
			value.timeout === undefined ? 25000 : value.timeout,
			'Request Timeout',
		),
		maxPages: positiveInteger(value.maxPages === undefined ? 100 : value.maxPages, 'Maximum Pages'),
		maxRetries,
	};
}

/** Read-only transport; never accepts a write endpoint or forwards response bodies in errors. */
export class LinkedInReadClient {
	private readonly session: LinkedInSession;
	constructor(
		http: HttpRequest,
		credentials: SessionCredentials,
		readonly options: ReadOptions,
		readonly signal?: AbortSignal,
		private readonly sleep = (ms: number) => wait(ms, undefined, { signal }),
	) {
		this.session = new LinkedInSession(http, credentials);
	}
	active(): void {
		if (this.signal?.aborted) throw new LinkedInFeedError('LinkedIn retrieval was cancelled.');
	}
	async request(path: string, method: 'GET' | 'POST', body?: unknown): Promise<Buffer> {
		const url = new URL(path, 'https://www.linkedin.com');
		if (
			url.origin !== 'https://www.linkedin.com' ||
			!(
				(method === 'GET' && url.pathname.startsWith('/voyager/api/')) ||
				(method === 'POST' &&
					(url.pathname === '/flagship-web/rsc-action/actions/component' ||
						url.pathname === '/flagship-web/rsc-action/actions/pagination' ||
						(url.pathname === '/flagship-web/rsc-action/actions/server-request' &&
							url.searchParams.get('sduiid') ===
								'com.linkedin.sdui.feed.update.comments.fetchReplies') ||
						/^\/flagship-web\/feed\/update\/urn:li:(activity|ugcPost):[1-9]\d*\/$/.test(
							url.pathname,
						)))
			)
		)
			throw new LinkedInFeedError('Unsupported LinkedIn read endpoint.');
		let budget = 60000;
		for (let attempt = 0; attempt <= this.options.maxRetries; attempt++) {
			this.active();
			let response: unknown;
			try {
				response = await this.session.request(
					url.href,
					method,
					this.options.timeout,
					this.signal,
					body,
					method === 'GET'
						? {
								Accept: 'application/vnd.linkedin.normalized+json+2.1',
								'x-restli-protocol-version': '2.0.0',
							}
						: {},
				);
			} catch (error) {
				this.active();
				if (error instanceof LinkedInFeedError) throw error;
				const code = error instanceof Error ? (error as Error & { code?: string }).code : undefined;
				const delay = retryDelay(undefined, attempt);
				if (
					['ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET', 'EAI_AGAIN', 'ENOTFOUND'].includes(
						code ?? '',
					) &&
					attempt < this.options.maxRetries &&
					delay <= budget
				) {
					budget -= delay;
					await this.pause(delay);
					continue;
				}
				throw new LinkedInFeedError(
					'LinkedIn read failed or timed out. No absence check was completed.',
				);
			}
			this.active();
			if (
				!isObject(response) ||
				!Number.isInteger(response.statusCode) ||
				!isObject(response.headers)
			)
				throw new LinkedInFeedError('Unexpected LinkedIn HTTP response.');
			const status = response.statusCode as number;
			const header = (name: string) =>
				Object.entries(response.headers as Record<string, unknown>).find(
					([k]) => k.toLowerCase() === name,
				)?.[1];
			if ([429, 502, 503, 504].includes(status)) {
				const delay = retryDelay(header('retry-after'), attempt);
				if (attempt < this.options.maxRetries && delay <= budget) {
					budget -= delay;
					await this.pause(delay);
					continue;
				}
				throw new LinkedInFeedError(
					`LinkedIn read returned HTTP ${status}. Retry after at least ${Math.ceil(delay / 1000)} seconds.`,
				);
			}
			if ([401, 403].includes(status) || (status >= 300 && status < 400))
				throw new LinkedInFeedError(
					'LinkedIn requires sign-in or session verification. Update the session credential.',
				);
			if (status < 200 || status >= 300)
				throw new LinkedInFeedError(`LinkedIn read returned HTTP ${status}.`);
			if (
				typeof header('content-type') === 'string' &&
				/html/i.test(header('content-type') as string)
			)
				throw new LinkedInFeedError('LinkedIn returned a sign-in or unsupported HTML page.');
			const bytes = response.body;
			if (!Buffer.isBuffer(bytes) && typeof bytes !== 'string' && !(bytes instanceof Uint8Array))
				throw new LinkedInFeedError('LinkedIn returned an unreadable response.');
			const result = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
			if (!result.length || result.length > 32 * 1024 * 1024)
				throw new LinkedInFeedError('LinkedIn returned an empty or oversized response.');
			return result;
		}
		throw new LinkedInFeedError('LinkedIn read retry budget exhausted.');
	}
	private async pause(ms: number): Promise<void> {
		try {
			await this.sleep(ms);
		} catch {
			this.active();
			throw new LinkedInFeedError('LinkedIn retry wait failed.');
		}
		this.active();
	}
	async json(path: string): Promise<unknown> {
		const bytes = await this.request(path, 'GET');
		try {
			return JSON.parse(bytes.toString('utf8'));
		} catch {
			throw new LinkedInFeedError('LinkedIn returned unsupported identity JSON.');
		}
	}
}
