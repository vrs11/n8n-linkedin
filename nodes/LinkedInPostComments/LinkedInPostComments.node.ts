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
import { postUrn } from '../shared/identity';
import { readOwnComments } from '../shared/postComments';
import type { CommentScope } from '../shared/postComments';
import { LinkedInReadClient, readOptions } from '../shared/read';
import { readProperties } from '../shared/readProperties';
import { toolDescriptionProperties } from '../shared/toolDescription';

export class LinkedInPostComments implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'LinkedIn Post Comments',
		name: 'linkedInPostComments',
		icon: { light: 'file:linkedinPostComments.svg', dark: 'file:linkedinPostComments.svg' },
		subtitle:
			'={{$parameter["operation"] === "hasMyComment" ? "Has My Comment" : "Get My Comments"}}',
		usableAsTool: true,
		group: ['input'],
		version: 1,
		description: 'Read or check your comments under a LinkedIn post using permanent member IDs',
		defaults: { name: 'LinkedIn Post Comments' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'linkedInSessionApi', required: true, testedBy: 'linkedInSessionTest' }],
		properties: [
			...toolDescriptionProperties(
				'Read your comments or check whether you have commented under a canonical LinkedIn post URN. Ownership uses permanent member IDs only. Returns one summary per input post, including an empty comments array when none match. hasCommented can be true, false, or null for unknown. Only false with checkedCompletely true is a completed negative check; this is current accessible state, not deleted-comment history.',
			),
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				default: 'hasMyComment',
				options: [
					{
						name: 'Get My Comments',
						value: 'getMyComments',
						action: 'Get my comments under a post',
						description: 'Read comments authored by the signed-in member',
					},
					{
						name: 'Has My Comment',
						value: 'hasMyComment',
						action: 'Check whether I commented under a post',
						description:
							'Stop on an own-comment match; return unknown if absence cannot be verified',
					},
				],
			},
			{
				displayName: 'Post URN',
				name: 'postUrn',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'urn:li:activity:123456789',
				description:
					'Canonical activity or ugcPost comment-thread URN returned by a LinkedIn posts node',
			},
			{
				displayName: 'Scope',
				name: 'scope',
				type: 'options',
				default: 'all',
				options: [
					{
						name: 'Comments and Replies',
						value: 'all',
						description: 'Count any own comment or reply as participation',
					},
					{
						name: 'Top-Level Comments',
						value: 'topLevel',
						description: 'Check only direct comments under the post',
					},
				],
				description:
					'Which comments count. Unloaded replies make an all-scope negative check unknown.',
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
			let post: string | null = null;
			try {
				if (signal?.aborted) throw new LinkedInFeedError('LinkedIn retrieval was cancelled.');
				const operation = this.getNodeParameter('operation', itemIndex);
				if (!['getMyComments', 'hasMyComment'].includes(operation as string))
					throw new LinkedInFeedError('Unsupported LinkedIn Post Comments operation.');
				post = postUrn(this.getNodeParameter('postUrn', itemIndex));
				const scope = this.getNodeParameter('scope', itemIndex);
				if (scope !== 'all' && scope !== 'topLevel')
					throw new LinkedInFeedError('Scope must be comments and replies or top-level comments.');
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
				const result = await readOwnComments(
					client,
					post,
					scope as CommentScope,
					operation === 'hasMyComment',
				);
				output.push({ json: result as unknown as IDataObject, pairedItem: { item: itemIndex } });
			} catch (error) {
				const message = signal?.aborted
					? 'LinkedIn retrieval was cancelled.'
					: error instanceof LinkedInFeedError
						? error.message
						: phase === 'credentials'
							? 'Could not load LinkedIn session credentials.'
							: phase === 'parameters'
								? 'Could not evaluate LinkedIn Post Comments parameters.'
								: 'LinkedIn comments could not be read. No absence check was completed.';
				if (!this.continueOnFail() || signal?.aborted)
					throw new NodeOperationError(this.getNode(), message, { itemIndex });
				output.push({
					json: {
						postUrn: post,
						hasCommented: null,
						status: 'unknown',
						checkedCompletely: false,
						complete: false,
						error: message,
					},
					pairedItem: { item: itemIndex },
				});
			}
		}
		return [output];
	}
}
