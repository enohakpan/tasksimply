import type {
	AnalysisResult,
	CompletionReport,
	EvidenceBundle,
	GithubChangeSummary,
	PullRequestLink,
	Subtask,
	SubtaskStatus,
	TaskSimplyConfig,
	TicketContext,
} from './types';

const WEEKDAYS = [
	'Sunday',
	'Monday',
	'Tuesday',
	'Wednesday',
	'Thursday',
	'Friday',
	'Saturday',
] as const;

export function isWorkComplete(result: Pick<AnalysisResult, 'subtasks'>): boolean {
	return (
		result.subtasks.length > 0 &&
		result.subtasks.every((subtask) => subtask.status === 'completed')
	);
}

export function syncCoverage(result: AnalysisResult): void {
	result.coverage = {
		complete: result.subtasks.filter((subtask) => subtask.status === 'completed')
			.length,
		total: result.subtasks.length,
	};
}

export function buildGreeting(reviewerName: string, now = new Date()): string {
	const name = reviewerName.trim() || 'Luke';
	const hour = now.getHours();
	const weekday = WEEKDAYS[now.getDay()] ?? 'Monday';
	const timeOfDay =
		hour < 12 ? 'good morning' : hour < 17 ? 'good afternoon' : 'good evening';
	let line = `Hello ${name}, ${timeOfDay} and happy ${weekday}.`;
	if (now.getDay() === 1) {
		line += ' I hope you had a great weekend.';
	}
	return line;
}

export function buildTicketUrl(
	ticket: Pick<TicketContext, 'key' | 'url'>,
	jiraBaseUrl?: string
): string | undefined {
	if (ticket.url && /\/browse\//i.test(ticket.url)) {
		return ticket.url.replace(/\/$/, '');
	}
	const key = ticket.key?.trim();
	const base = (jiraBaseUrl ?? '').replace(/\/$/, '');
	if (key && base) {
		return `${base}/browse/${key}`;
	}
	if (ticket.url) {
		return ticket.url;
	}
	return undefined;
}

export function extractPrLinks(github: GithubChangeSummary[]): PullRequestLink[] {
	const seen = new Set<string>();
	const links: PullRequestLink[] = [];

	const push = (repo: string, url: string, title?: string) => {
		const trimmed = url.trim();
		if (!trimmed || seen.has(trimmed)) {
			return;
		}
		seen.add(trimmed);
		links.push({ repo, url: trimmed, title });
	};

	for (const item of github) {
		if (item.prUrl) {
			push(item.label, item.prUrl, item.prTitle);
			continue;
		}
		const fromSummary = item.summary?.match(
			/https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/gi
		) ?? [];
		for (const url of fromSummary) {
			push(item.label, url);
		}
	}

	return links;
}

export function fallbackNarrative(
	ticket: TicketContext,
	subtasks: Subtask[]
): Pick<CompletionReport, 'workTitle' | 'problemStatement' | 'changesSummary'> {
	const workTitle = (ticket.summary || 'this ticket').replace(/^[A-Z][A-Z0-9]+-\d+\s*[:\-]\s*/, '').trim();
	const problem = firstSentences(ticket.description, 2) || `The problem was ${workTitle}.`;
	const done = subtasks.filter((s) => s.status === 'completed' || s.status === 'partial');
	const changes =
		done.length > 0
			? `I updated it so that ${done
					.map((s) => s.description.replace(/\.\s*$/, ''))
					.slice(0, 4)
					.join(', and ')}.`
			: `I have the work broken down and am still implementing ${workTitle}.`;
	return {
		workTitle,
		problemStatement: problem.startsWith('The problem')
			? problem
			: `The problem was basically that ${uncapitalize(problem)}`,
		changesSummary: changes,
	};
}

export function formatCompletionReport(
	result: AnalysisResult,
	reviewerName: string,
	now = new Date()
): string {
	const report = result.report;
	if (!report) {
		return '';
	}

	const complete = isWorkComplete(result);
	if (!complete) {
		return '';
	}

	const workTitle = report.workTitle || result.ticketTitle;
	const greeting = buildGreeting(reviewerName, now);
	const hasPrs = report.prLinks.length > 0;
	const hasTicket = Boolean(report.ticketUrl);
	const attachedLinks =
		hasPrs && hasTicket
			? 'The ticket and PR links have been attached below'
			: hasPrs
				? 'The PR links have been attached below'
				: hasTicket
					? 'The ticket link is attached below'
					: 'Details are below';
	const opener = `I have completed work and all tests on the ${workTitle} and hope you'd take a look at it for me whenever you're free. ${attachedLinks}. Please let me know if there's anything else I need to do before it's ready for push.`;

	const links = [
		report.ticketUrl,
		...report.prLinks.map((link) => link.url),
	].filter((url): url is string => Boolean(url));

	const paragraphs = [
		greeting,
		opener,
		report.problemStatement,
		report.changesSummary,
	].filter((block) => Boolean(block && block.trim()));

	const linkBlock = links.join('\n');
	return `${paragraphs.join('\n')}${linkBlock ? `\n${linkBlock}` : ''}\n\nPlease let me know if there's anything. Thank you\n`;
}

export function refreshReportText(
	result: AnalysisResult,
	reviewerName: string,
	now = new Date()
): AnalysisResult {
	syncCoverage(result);
	if (!isWorkComplete(result)) {
		result.report = undefined;
		result.reportText = undefined;
		return result;
	}
	if (result.report) {
		result.reportText = formatCompletionReport(result, reviewerName, now);
	}
	return result;
}

export async function attachReportIfComplete(
	ticket: TicketContext,
	result: AnalysisResult,
	evidence: EvidenceBundle,
	config: TaskSimplyConfig
): Promise<AnalysisResult> {
	result.ticketUrl = buildTicketUrl(ticket, config.jiraBaseUrl);
	if (!isWorkComplete(result)) {
		result.report = undefined;
		result.reportText = undefined;
		return result;
	}
	return generateCompletionReport(ticket, result, evidence, config);
}

export async function generateCompletionReport(
	ticket: TicketContext,
	result: AnalysisResult,
	evidence: EvidenceBundle,
	config: TaskSimplyConfig
): Promise<AnalysisResult> {
	const ticketUrl = buildTicketUrl(ticket, config.jiraBaseUrl);
	const prLinks = extractPrLinks(evidence.github);
	const fallback = fallbackNarrative(ticket, result.subtasks);
	let narrative = fallback;

	try {
		const generated = await draftNarrative(ticket, result, evidence, config);
		if (generated) {
			narrative = generated;
		}
	} catch {
		narrative = fallback;
	}

	result.ticketUrl = ticketUrl;
	result.report = {
		workTitle: narrative.workTitle || fallback.workTitle,
		problemStatement: narrative.problemStatement || fallback.problemStatement,
		changesSummary: narrative.changesSummary || fallback.changesSummary,
		ticketUrl,
		ticketKey: ticket.key,
		prLinks,
		generatedAt: Date.now(),
	};
	return refreshReportText(result, config.reportReviewerName);
}

export function applySubtaskStatus(
	result: AnalysisResult,
	index: number,
	status: SubtaskStatus,
	reviewerName: string
): AnalysisResult {
	const subtask = result.subtasks[index];
	if (!subtask) {
		return result;
	}
	subtask.status = status;
	subtask.statusSource = 'user';
	syncCoverage(result);
	if (!isWorkComplete(result)) {
		result.report = undefined;
		result.reportText = undefined;
		return result;
	}
	if (!result.report) {
		const fallback = fallbackNarrative(
			{
				summary: result.ticketTitle,
				description: result.notes || result.ticketTitle,
				source: 'paste',
				key: result.parentKey,
				url: result.ticketUrl,
			},
			result.subtasks
		);
		result.report = {
			...fallback,
			ticketUrl: result.ticketUrl,
			ticketKey: result.parentKey,
			prLinks: [],
			generatedAt: Date.now(),
		};
	}
	return refreshReportText(result, reviewerName);
}

async function draftNarrative(
	ticket: TicketContext,
	result: AnalysisResult,
	evidence: EvidenceBundle,
	config: TaskSimplyConfig
): Promise<Pick<CompletionReport, 'workTitle' | 'problemStatement' | 'changesSummary'> | undefined> {
	if (!config.openaiApiKey) {
		return undefined;
	}

	const response = await fetch('https://api.openai.com/v1/chat/completions', {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${config.openaiApiKey}`,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({
			model: config.openaiModel || 'gpt-4o',
			temperature: 0.3,
			response_format: { type: 'json_object' },
			messages: [
				{
					role: 'system',
					content: [
						'You write short status-update emails in a natural, conversational voice.',
						'The writer is a developer reporting to their manager after finishing (or making progress on) a ticket.',
						'Return ONLY JSON with keys: workTitle, problemStatement, changesSummary.',
						'workTitle: a short human name for the work (not the Jira key), e.g. "NCOT Tag Automation".',
						'problemStatement: 1-2 sentences starting like "The problem was basically that...".',
						'changesSummary: 1-3 sentences in first person about what was actually done, starting like "I updated it so that..." or "So far I...".',
						'Do not include a greeting, URLs, ticket keys, PR links, or a closing.',
						'Do not mention TaskSimply, AI, subtask scoring, or evidence.',
						'Do not invent dates (like "last week") or work that the findings do not support.',
						'The work is complete — write the finished-work version, not a progress update.',
					].join('\n'),
				},
				{
					role: 'user',
					content: JSON.stringify({
						ticket: {
							key: ticket.key,
							summary: ticket.summary,
							description: ticket.description.slice(0, 4000),
							status: ticket.status,
						},
						coverage: result.coverage,
						complete: isWorkComplete(result),
						findings: result.subtasks.map((subtask) => ({
							title: subtask.title,
							status: subtask.status,
							description: subtask.description,
							where: subtask.where,
							evidence: subtask.evidence,
						})),
						prRepos: evidence.github
							.filter((item) => item.prUrl || item.available)
							.map((item) => item.label),
						notes: result.notes,
					}),
				},
			],
		}),
	});

	if (!response.ok) {
		return undefined;
	}

	const data = (await response.json()) as {
		choices?: Array<{ message?: { content?: string } }>;
	};
	const content = data.choices?.[0]?.message?.content;
	if (!content) {
		return undefined;
	}

	const parsed = JSON.parse(content) as {
		workTitle?: string;
		problemStatement?: string;
		changesSummary?: string;
	};
	const workTitle = (parsed.workTitle ?? '').trim();
	const problemStatement = (parsed.problemStatement ?? '').trim();
	const changesSummary = (parsed.changesSummary ?? '').trim();
	if (!workTitle || !problemStatement || !changesSummary) {
		return undefined;
	}
	return { workTitle, problemStatement, changesSummary };
}

function firstSentences(text: string, count: number): string {
	const cleaned = text
		.replace(/\s+/g, ' ')
		.replace(/^Existing Jira subtasks:.*$/i, '')
		.trim();
	if (!cleaned) {
		return '';
	}
	const parts = cleaned.match(/[^.!?]+[.!?]+/g);
	if (!parts || parts.length === 0) {
		return cleaned.slice(0, 280);
	}
	return parts.slice(0, count).join(' ').trim();
}

function uncapitalize(text: string): string {
	if (!text) {
		return text;
	}
	return text.charAt(0).toLowerCase() + text.slice(1);
}
