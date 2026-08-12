import type {
	AnalysisResult,
	EvidenceBundle,
	Subtask,
	SubtaskStatus,
	TaskSimplyConfig,
	TicketContext,
} from './types';
import { formatGithubEvidence } from './github';
import { formatLocalEvidence } from './gitLocal';
import { formatRepoHints } from './repoSearch';
import {
	formatFileSnippets,
	formatTicketCommits,
	ticketLooksDone,
} from './evidence';

interface AgentJson {
	ticketTitle?: string;
	subtasks?: Array<{
		title?: string;
		status?: string;
		description?: string;
		where?: string;
		evidence?: string;
	}>;
	notes?: string;
}

function normalizeStatus(value: unknown): SubtaskStatus {
	const raw = String(value ?? '')
		.trim()
		.toLowerCase();
	if (raw === 'completed' || raw === 'complete' || raw === 'done') {
		return 'completed';
	}
	if (raw === 'partial' || raw === 'partially' || raw === 'in_progress' || raw === 'in-progress') {
		return 'partial';
	}
	return 'incomplete';
}

function buildPrompt(
	ticket: TicketContext,
	evidence: EvidenceBundle,
	previousTitles: string[]
): { system: string; user: string } {
	const done = ticketLooksDone(ticket);
	const system = [
		'You are TaskSimply, an agent that plans Jira subtasks and audits code evidence.',
		'Use the REAL ticket summary/description as the only source of product intent.',
		'Never invent an unrelated theme (e.g. random utility refactors) if the ticket is about something else.',
		'For each subtask provide title, short description, where, status, evidence.',
		'where must use real paths from repoSearchHits, ticketCommitFiles, or snippets when possible.',
		'STATUS SCORING RULES (important):',
		'- Local git diffs being empty does NOT mean incomplete. Merged/completed work often has a clean tree.',
		'- Treat commits that mention the ticket key, files touched by those commits, and matching implementation snippets as strong evidence.',
		'- If implementation clearly exists for a subtask, mark completed even with no current local diff.',
		'- Mark partial when some wiring exists but acceptance outcome is incomplete.',
		'- Mark incomplete only when there is little/no supporting code or commits.',
		done
			? '- Jira status is Done/Closed: prefer completed/partial when code evidence exists; do not default everything to incomplete.'
			: '- Jira status is not Done: be balanced, still credit existing code.',
		'If previousTitles are provided AND they still match THIS ticket theme, reuse them. If they look unrelated to the ticket, IGNORE them and create a fresh plan.',
		'Return ONLY valid JSON.',
	].join(' ');

	const user = JSON.stringify(
		{
			ticket: {
				key: ticket.key,
				summary: ticket.summary,
				description: ticket.description.slice(0, 12000),
				status: ticket.status,
				issueType: ticket.issueType,
				source: ticket.source,
				jiraFetched: ticket.jiraFetched,
			},
			previousTitles,
			repoSearchHits: formatRepoHints(evidence.repoHints ?? []).slice(0, 10000),
			ticketCommits: formatTicketCommits(evidence.ticketCommits ?? []).slice(0, 8000),
			implementationSnippets: formatFileSnippets(evidence.fileSnippets ?? []).slice(
				0,
				12000
			),
			localEvidence: formatLocalEvidence(evidence.local).slice(0, 10000),
			githubEvidence: formatGithubEvidence(evidence.github).slice(0, 5000),
			schema: {
				ticketTitle: 'string (must reflect real ticket summary)',
				subtasks: [
					{
						title: 'string',
						description: 'short string',
						where: 'repo: path/to/file OR none found',
						status: 'completed|partial|incomplete',
						evidence: 'short string citing commits/files/snippets',
					},
				],
				notes: 'optional string',
			},
			rules: [
				'Prefer 3-7 subtasks grounded in the ticket description.',
				'ticketTitle must be the real Jira summary (or a faithful short form), never a guessed theme.',
				'Do not invent fake file paths.',
				'If ticketCommits or snippets support a subtask, status should usually be completed or partial, with evidence citing them.',
			],
		},
		null,
		2
	);

	return { system, user };
}

function coerceResult(parsed: AgentJson, ticket: TicketContext): AnalysisResult {
	const subtasks: Subtask[] = (parsed.subtasks ?? [])
		.map((item) => ({
			title: (item.title ?? '').trim(),
			description:
				(item.description ?? '').trim() ||
				'Implement this part of the ticket in the most relevant existing area.',
			where: (item.where ?? 'none found').trim() || 'none found',
			status: normalizeStatus(item.status),
			evidence: (item.evidence ?? 'none found').trim() || 'none found',
		}))
		.filter((item) => item.title.length > 0);

	if (subtasks.length === 0) {
		subtasks.push({
			title: 'Investigate and implement ticket requirements',
			description:
				'Break down and implement the ticket using the closest matching files in the workspace.',
			where: 'none found',
			status: 'incomplete',
			evidence: 'none found',
		});
	}

	const complete = subtasks.filter((s) => s.status === 'completed').length;
	return {
		ticketTitle:
			(parsed.ticketTitle ?? ticket.summary).trim() || ticket.summary,
		parentKey: ticket.key,
		subtasks,
		coverage: {
			complete,
			total: subtasks.length,
		},
		notes: parsed.notes?.trim(),
	};
}

export async function analyzeTask(
	ticket: TicketContext,
	evidence: EvidenceBundle,
	config: TaskSimplyConfig,
	previousTitles: string[] = []
): Promise<AnalysisResult> {
	if (!config.openaiApiKey) {
		throw new Error(
			'Missing OpenAI API key. Run “TaskSimply: Set OpenAI API Key”, or set tasksimply.openaiApiKey / OPENAI_API_KEY.'
		);
	}

	if (!ticket.description || ticket.description.length < 20) {
		throw new Error(
			'Ticket description is too thin to plan accurately. Fetch from Jira (set credentials) or paste the full description.'
		);
	}

	const { system, user } = buildPrompt(ticket, evidence, previousTitles);
	const response = await fetch('https://api.openai.com/v1/chat/completions', {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${config.openaiApiKey}`,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({
			model: config.openaiModel || 'gpt-4o-mini',
			temperature: 0.1,
			response_format: { type: 'json_object' },
			messages: [
				{ role: 'system', content: system },
				{ role: 'user', content: user },
			],
		}),
	});

	if (!response.ok) {
		const body = await response.text();
		throw new Error(`OpenAI request failed (${response.status}): ${body.slice(0, 400)}`);
	}

	const data = (await response.json()) as {
		choices?: Array<{ message?: { content?: string } }>;
	};
	const content = data.choices?.[0]?.message?.content;
	if (!content) {
		throw new Error('OpenAI returned an empty response.');
	}

	let parsed: AgentJson;
	try {
		parsed = JSON.parse(content) as AgentJson;
	} catch {
		throw new Error(`OpenAI returned non-JSON content: ${content.slice(0, 200)}`);
	}

	return coerceResult(parsed, ticket);
}
