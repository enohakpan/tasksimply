import type { AnalysisResult, Subtask, SubtaskStatus } from './types';

function statusLabel(status: SubtaskStatus): string {
	switch (status) {
		case 'completed':
			return 'COMPLETED';
		case 'partial':
			return 'PARTIAL';
		default:
			return 'INCOMPLETE';
	}
}

/** Plain title only — no status, no numbering. */
export function formatSubtaskTitle(subtask: Subtask): string {
	return (subtask.title || '').trim();
}

/** Description only; includes Where when useful for Jira paste. */
export function formatSubtaskDescription(subtask: Subtask): string {
	const description = (subtask.description || '').trim();
	const where = (subtask.where || '').trim();
	if (where && where !== 'none found') {
		return `${description}\n\nWhere: ${where}`.trim();
	}
	return description;
}

export function formatSubtask(subtask: Subtask, index?: number): string {
	const prefix = typeof index === 'number' ? `${index + 1}. ` : '';
	const lines = [
		`${prefix}[${statusLabel(subtask.status)}] ${subtask.title}`,
		`Description: ${subtask.description || ''}`.trim(),
		`Where: ${subtask.where || 'none found'}`,
		`Evidence: ${subtask.evidence || 'none found'}`,
	];
	return lines.join('\n');
}

export function formatForJira(result: AnalysisResult): string {
	const lines: string[] = [];
	lines.push(`Ticket: ${result.ticketTitle}`);
	lines.push('');
	lines.push('Subtasks:');
	result.subtasks.forEach((subtask, index) => {
		lines.push(formatSubtask(subtask, index));
		lines.push('');
	});
	lines.push(
		`Coverage: ${result.coverage.complete}/${result.coverage.total} complete`
	);
	if (result.notes) {
		lines.push('');
		lines.push(`Notes: ${result.notes}`);
	}
	return lines.join('\n').trim() + '\n';
}
