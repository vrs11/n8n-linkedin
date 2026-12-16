import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { LinkedInFeedError, positiveInteger } from '../LinkedInFeed/lib/types';
import type { SessionCredentials } from '../LinkedInFeed/lib/types';
import { sessionMethods } from '../shared/credentialTest';
import { getMyComments } from '../shared/myComments';
import { LinkedInReadClient, readOptions } from '../shared/read';
import { readProperties } from '../shared/readProperties';
import { toolDescriptionProperties } from '../shared/toolDescription';

export class LinkedInMyComments implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'LinkedIn My Comments',
		name: 'linkedInMyComments',
		icon: { light: 'file:linkedinMyComments.svg', dark: 'file:linkedinMyComments.svg' },
		subtitle: 'Load My Comments',
		usableAsTool: true,
		group: ['input'],
		version: 1,
		description: 'Retrieve recent comments authored by the signed-in LinkedIn member',
		defaults: { name: 'LinkedIn My Comments' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'linkedInSessionApi', required: true, testedBy: 'linkedInSessionTest' }],
		properties: [
			...toolDescriptionProperties(
				'Load recent comments authored by the signed-in LinkedIn member. Limit is a positive whole number. Returns one item per comment with permanent comment, post, member, and profile URNs and comment text. Uses the account comments activity feed.',
			),
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				default: 'loadMyComments',
				options: [
					{
						name: 'Load My Comments',
						value: 'loadMyComments',
						action: 'Load my comments',
						description: 'Retrieve recent comments authored by the signed-in member',
					},
				],
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				default: 50,
				typeOptions: { minValue: 1, numberPrecision: 0 },
				description: 'Max number of results to return',
			},
			readProperties(true),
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
				if (this.getNodeParameter('operation', itemIndex) !== 'loadMyComments')
					throw new LinkedInFeedError('Unsupported LinkedIn My Comments operation.');
				const limit = positiveInteger(this.getNodeParameter('limit', itemIndex), 'Limit');
				const rawOptions = this.getNodeParameter('options', itemIndex, {});
				const options = readOptions(rawOptions);
				const pages = (rawOptions as IDataObject).maxPages;
				const maxPages = positiveInteger(pages === undefined ? 100 : pages, 'Maximum Pages');
				phase = 'credentials';
				const credentials = await this.getCredentials('linkedInSessionApi', itemIndex);
				phase = 'read';
				const client = new LinkedInReadClient(
					this.helpers.httpRequest.bind(this),
					credentials as unknown as SessionCredentials,
					options,
					signal,
				);
				const comments = await getMyComments(client, limit, maxPages);
				output.push(
					...comments.map((comment) => ({
						json: comment as unknown as IDataObject,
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
								? 'Could not evaluate LinkedIn My Comments parameters.'
								: 'LinkedIn comments could not be retrieved. No collection was completed.';
				if (!this.continueOnFail() || signal?.aborted)
					throw new NodeOperationError(this.getNode(), message, { itemIndex });
				output.push({ json: { error: message }, pairedItem: { item: itemIndex } });
			}
		}
		return [output];
	}
}
