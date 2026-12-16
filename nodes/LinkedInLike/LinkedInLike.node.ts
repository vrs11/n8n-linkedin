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
import { toolDescriptionProperties } from '../shared/toolDescription';
import { likeOptions, likePost, UNKNOWN_OUTCOME } from './lib/like';

export class LinkedInLike implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'LinkedIn Like',
		name: 'linkedInLike',
		icon: { light: 'file:linkedinLike.svg', dark: 'file:linkedinLike.svg' },
		subtitle: 'Like Post',
		usableAsTool: true,
		group: ['output'],
		version: 1,
		description: 'Like a LinkedIn post using its permanent post URN',
		defaults: { name: 'LinkedIn Like' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'linkedInSessionApi', required: true, testedBy: 'linkedInSessionTest' }],
		properties: [
			...toolDescriptionProperties(
				'Like one LinkedIn post using its permanent activity or ugcPost URN. Supply the postUrn string argument. Returns liked=true only after LinkedIn confirms the reaction for that exact post. If confirmation is lost, check the post before retrying.',
			),
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Like Post',
						value: 'likePost',
						action: 'Like a post',
						description: 'Add a Like reaction to a post',
					},
				],
				default: 'likePost',
			},
			{
				displayName: 'Post URN',
				name: 'postUrn',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'urn:li:activity:123456789',
				description: 'Post URN (activity or ugcPost) returned by LinkedIn Feed or Person Posts',
				hint: 'Use the urn returned by LinkedIn Feed. For AI tools, define this parameter with type string.',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Request Timeout (Ms)',
						name: 'timeout',
						type: 'number',
						default: 25000,
						typeOptions: { minValue: 1, numberPrecision: 0 },
						description: 'Maximum time to wait for each HTTP request in milliseconds',
					},
				],
			},
		],
	};
	methods = sessionMethods;
	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const output: INodeExecutionData[] = [];
		const items = this.getInputData();
		const signal = this.getExecutionCancelSignal();
		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			let phase: 'parameters' | 'credentials' | 'like' = 'parameters';
			try {
				if (signal?.aborted)
					throw new LinkedInFeedError('LinkedIn Like was cancelled before submission.');
				if (this.getNodeParameter('operation', itemIndex) !== 'likePost')
					throw new LinkedInFeedError('Unsupported LinkedIn Like operation.');
				const options = likeOptions(
					this.getNodeParameter('postUrn', itemIndex),
					this.getNodeParameter('options', itemIndex, {}),
				);
				phase = 'credentials';
				const credentials = await this.getCredentials('linkedInSessionApi', itemIndex);
				if (signal?.aborted)
					throw new LinkedInFeedError('LinkedIn Like was cancelled before submission.');
				phase = 'like';
				const result = await likePost(
					this.helpers.httpRequest.bind(this),
					credentials as unknown as SessionCredentials,
					options,
					signal,
				);
				output.push({ json: result as unknown as IDataObject, pairedItem: { item: itemIndex } });
			} catch (error) {
				const message =
					error instanceof LinkedInFeedError
						? error.message
						: phase === 'parameters'
							? 'Could not evaluate LinkedIn Like parameters. Check the Post URN and Options expressions.'
							: phase === 'credentials'
								? 'Could not load LinkedIn session credentials. Check the selected credential and access permissions.'
								: UNKNOWN_OUTCOME;
				if (signal?.aborted || !this.continueOnFail())
					throw new NodeOperationError(this.getNode(), message, { itemIndex });
				output.push({ json: { error: message }, pairedItem: { item: itemIndex } });
			}
		}
		return [output];
	}
}
