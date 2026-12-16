/** Fabricated response shaped like the captured reaction confirmation. No captured IDs or cookies. */
export const reactionAction = (postUrn: string, type = 'CommitStates') => ({
	$type: `proto.sdui.actions.core.${type}`,
	value: { keys: [{ key: { value: { $case: 'id', id: `reactionState-${postUrn}` } } }] },
});

export function likeResult(
	postUrn = 'urn:li:ugcPost:101',
	errors: unknown[] = [],
	actions: unknown[] = [reactionAction(postUrn)],
) {
	return Buffer.from(
		`0:${JSON.stringify({
			states: [],
			response: {
				$type: 'proto.sdui.responses.ServerRequestResponse',
				errors,
				isRetryable: false,
				completionAction: { actions },
			},
		})}\n`,
	);
}
