import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { LinkedInFeedError } from '../LinkedInFeed/lib/types';
import type { SessionCredentials } from '../LinkedInFeed/lib/types';
import { sessionMethods } from '../shared/credentialTest';
import { profileUrn } from '../shared/identity';
import { getPersonPosts, personPostLimit } from '../shared/personPosts';
import { LinkedInReadClient, readOptions } from '../shared/read';
import { readProperties } from '../shared/readProperties';
import { toolDescriptionProperties } from '../shared/toolDescription';

export class LinkedInPersonPosts implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'LinkedIn Person Posts',
		name: 'linkedInPersonPosts',
		icon: { light: 'file:linkedinPersonPosts.svg', dark: 'file:linkedinPersonPosts.svg' },
		subtitle: 'Get Recent Posts',
		usableAsTool: true,
		group: ['input'],
		version: 1,
		description: 'Retrieve up to 10 recent posts for a permanent LinkedIn profile ID',
		defaults: { name: 'LinkedIn Person Posts' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'linkedInSessionApi', required: true, testedBy: 'linkedInSessionTest' }],
		properties: [
			...toolDescriptionProperties(
				'Retrieve 1 to 10 recent LinkedIn profile posts using a permanent urn:li:fsd_profile ID. Names, aliases and profile URLs are not accepted as identity. Returns canonical post URNs ready for stored-ID filtering and comment creation. Includes reposts with their canonical comment thread.',
			),
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				default: 'getPosts',
				options: [
					{
						name: 'Get Recent Posts',
						value: 'getPosts',
						action: 'Get recent person posts',
						description: 'Retrieve recent posts by permanent profile ID',
					},
				],
			},
			{
				displayName: 'Profile URN',
				name: 'profileUrn',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'urn:li:fsd_profile:ACo...',
				description:
					'Permanent LinkedIn profile entity URN. Names, aliases, and URLs are not accepted.',
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				default: 10,
				typeOptions: { minValue: 1, maxValue: 10, numberPrecision: 0 },
				description: 'Max number of results to return',
			},
			readProperties(),
		],
	};
	methods = sessionMethods;
	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const output: INodeExecutionData[] = [];
		const signal = this.getExecutionCancelSignal();
		for (let itemIndex = 0; itemIndex < this.getInputData().length; itemIndex++) {
			let phase = 'parameters';
			try {
				if (signal?.aborted) throw new LinkedInFeedError('LinkedIn retrieval was cancelled.');
				if (this.getNodeParameter('operation', itemIndex) !== 'getPosts')
					throw new LinkedInFeedError('Unsupported LinkedIn Person Posts operation.');
				const target = profileUrn(this.getNodeParameter('profileUrn', itemIndex));
				const limit = personPostLimit(this.getNodeParameter('limit', itemIndex));
				const options = readOptions(this.getNodeParameter('options', itemIndex, {}));
				phase = 'credentials';
				const credentials = await this.getCredentials('linkedInSessionApi', itemIndex);
				phase = 'read';
				const client = new LinkedInReadClient(
					this.helpers.httpRequest.bind(this),
					credentials as unknown as SessionCredentials,
					options,
					signal,
				);
				const posts = await getPersonPosts(client, target, limit);
				output.push(
					...posts.map((post) => ({
						json: post as unknown as IDataObject,
						pairedItem: { item: itemIndex },
					})),
				);
			} catch (error) {
				const message = signal?.aborted
					? 'LinkedIn retrieval was cancelled.'
					: error instanceof LinkedInFeedError
						? error.message
						: phase === 'credentials'
							? 'Could not load LinkedIn session credentials.'
							: phase === 'parameters'
								? 'Could not evaluate LinkedIn Person Posts parameters.'
								: 'LinkedIn person posts could not be retrieved. No collection was completed.';
				if (!this.continueOnFail() || signal?.aborted)
					throw new NodeOperationError(this.getNode(), message, { itemIndex });
				output.push({ json: { error: message }, pairedItem: { item: itemIndex } });
			}
		}
		return [output];
	}
}
