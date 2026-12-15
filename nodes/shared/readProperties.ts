import type { INodeProperties } from 'n8n-workflow';

export function readProperties(pagination = false): INodeProperties {
	return {
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		options: [
			...(pagination
				? [
						{
							displayName: 'Maximum Pages',
							name: 'maxPages',
							type: 'number' as const,
							default: 100,
							typeOptions: { minValue: 1, numberPrecision: 0 },
							description:
								'Maximum comment pages to read. Reaching this limit returns unknown, never false.',
						},
					]
				: []),
			{
				displayName: 'Maximum Retries',
				name: 'maxRetries',
				type: 'number',
				default: 2,
				typeOptions: { minValue: 0, maxValue: 10, numberPrecision: 0 },
				description: 'Maximum retries per read request',
			},
			{
				displayName: 'Request Timeout (Ms)',
				name: 'timeout',
				type: 'number',
				default: 25000,
				typeOptions: { minValue: 1, numberPrecision: 0 },
				description: 'Maximum time in milliseconds to wait for each HTTP request',
			},
		],
	};
}
