import type { TaskSimplyConfig, TicketContext } from './types';

const JIRA_BROWSE_RE =
	/https?:\/\/([a-zA-Z0-9.-]+\.atlassian\.net)(?:\/jira)?\/browse\/([A-Z][A-Z0-9]+-\d+)/i;
const JIRA_SELECTED_RE =
	/https?:\/\/([a-zA-Z0-9.-]+\.atlassian\.net)\/[^\s]*[?&]selectedIssue=([A-Z][A-Z0-9]+-\d+)/i;
const JIRA_KEY_RE = /\b([A-Z][A-Z0-9]+-\d+)\b/;

export function extractJiraKey(input: string): string | undefined {
	const browse = input.match(JIRA_BROWSE_RE);
	if (browse?.[2]) {
		return browse[2].toUpperCase();
	}
	const selected = input.match(JIRA_SELECTED_RE);
	if (selected?.[2]) {
		return selected[2].toUpperCase();
	}
	const keyMatch = input.match(JIRA_KEY_RE);
	return keyMatch?.[1]?.toUpperCase();
}

export function extractJiraUrl(input: string): string | undefined {
	const match = input.match(/https?:\/\/[^\s]+/i);
	return match?.[0];
}

export function extractJiraHost(input: string): string | undefined {
	const browse = input.match(JIRA_BROWSE_RE);
	if (browse?.[1]) {
		return `https://${browse[1]}`;
	}
	const selected = input.match(JIRA_SELECTED_RE);
	if (selected?.[1]) {
		return `https://${selected[1]}`;
	}
	return undefined;
}

function stripHtml(html: string): string {
	return html
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<\/p>/gi, '\n\n')
		.replace(/<[^>]+>/g, '')
		.replace(/&nbsp;/g, ' ')
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

function adfOrStringToText(value: unknown): string {
	if (!value) {
		return '';
	}
	if (typeof value === 'string') {
		return stripHtml(value);
	}
	const chunks: string[] = [];
	const walk = (node: unknown): void => {
		if (!node || typeof node !== 'object') {
			return;
		}
		const obj = node as {
			type?: string;
			text?: string;
			content?: unknown[];
			attrs?: { url?: string };
		};
		if (typeof obj.text === 'string') {
			chunks.push(obj.text);
		}
		if (obj.type === 'hardBreak') {
			chunks.push('\n');
		}
		if (obj.type === 'inlineCard' && obj.attrs?.url) {
			chunks.push(` ${obj.attrs.url} `);
		}
		if (Array.isArray(obj.content)) {
			for (const child of obj.content) {
				walk(child);
			}
			if (
				obj.type === 'paragraph' ||
				obj.type === 'heading' ||
				obj.type === 'listItem'
			) {
				chunks.push('\n');
			}
		}
	};
	walk(value);
	return chunks.join('').replace(/\n{3,}/g, '\n\n').trim();
}

export function hasJiraAuth(config: TaskSimplyConfig): boolean {
	return Boolean(config.jiraBaseUrl && config.jiraEmail && config.jiraApiToken);
}

async function fetchJiraIssue(
	key: string,
	config: TaskSimplyConfig
): Promise<{
	summary: string;
	description: string;
	status?: string;
	issueType?: string;
}> {
	if (!hasJiraAuth(config)) {
		throw new Error(
			'Jira credentials are not set. Run “TaskSimply: Set Jira Credentials”.'
		);
	}

	const auth = Buffer.from(`${config.jiraEmail}:${config.jiraApiToken}`).toString(
		'base64'
	);
	const fields = [
		'summary',
		'description',
		'status',
		'issuetype',
		'comment',
		'subtasks',
		'parent',
	].join(',');
	const url = `${config.jiraBaseUrl}/rest/api/3/issue/${encodeURIComponent(key)}?fields=${fields}`;
	const response = await fetch(url, {
		headers: {
			Authorization: `Basic ${auth}`,
			Accept: 'application/json',
		},
	});

	if (!response.ok) {
		const body = await response.text();
		throw new Error(`Jira fetch failed (${response.status}): ${body.slice(0, 300)}`);
	}

	const data = (await response.json()) as {
		fields?: {
			summary?: string;
			description?: unknown;
			status?: { name?: string };
			issuetype?: { name?: string };
			comment?: { comments?: Array<{ body?: unknown }>; total?: number };
			subtasks?: Array<{ key?: string; fields?: { summary?: string } }>;
		};
	};

	const summary = data.fields?.summary ?? key;
	let description = adfOrStringToText(data.fields?.description);

	const subtasks = data.fields?.subtasks ?? [];
	if (subtasks.length > 0) {
		description +=
			'\n\nExisting Jira subtasks:\n' +
			subtasks
				.map((s) => `- ${s.key}: ${s.fields?.summary ?? ''}`.trim())
				.join('\n');
	}

	const comments = data.fields?.comment?.comments ?? [];
	if (comments.length > 0) {
		const recent = comments.slice(-5).map((c) => adfOrStringToText(c.body));
		description += '\n\nRecent comments:\n' + recent.filter(Boolean).join('\n---\n');
	}

	return {
		summary,
		description: description || summary,
		status: data.fields?.status?.name,
		issueType: data.fields?.issuetype?.name,
	};
}

export async function getTicketContext(
	input: string,
	config: TaskSimplyConfig
): Promise<TicketContext> {
	const trimmed = input.trim();
	if (!trimmed) {
		throw new Error('Paste a Jira URL or task description first.');
	}

	const key = extractJiraKey(trimmed);
	const url = extractJiraUrl(trimmed);
	const hostFromUrl = extractJiraHost(trimmed);
	const looksLikeUrlOnly =
		Boolean(url) && trimmed.replace(url ?? '', '').trim().length < 8;
	const wantsJiraFetch = Boolean(key && (looksLikeUrlOnly || Boolean(url)));

	if (wantsJiraFetch) {
		if (!hasJiraAuth(config)) {
			throw new Error(
				'This looks like a Jira URL/key, but Jira credentials are missing. Run “TaskSimply: Set Jira Credentials”, then try again.'
			);
		}

		// If URL host differs and config base is empty-ish, prefer URL host when it matches config domain pattern
		const effectiveConfig =
			hostFromUrl && !config.jiraBaseUrl
				? { ...config, jiraBaseUrl: hostFromUrl }
				: config;

		const issue = await fetchJiraIssue(key!, effectiveConfig);
		return {
			key,
			summary: issue.summary,
			description: issue.description,
			source: 'url',
			url,
			status: issue.status,
			issueType: issue.issueType,
			jiraFetched: true,
		};
	}

	// Pasted description (optionally includes a key + extra text)
	if (key && hasJiraAuth(config) && looksLikeBareKey(trimmed, key)) {
		const issue = await fetchJiraIssue(key, config);
		return {
			key,
			summary: issue.summary,
			description: issue.description,
			source: 'url',
			status: issue.status,
			issueType: issue.issueType,
			jiraFetched: true,
		};
	}

	const firstLine =
		trimmed.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? 'Task';
	const summary = key ? `${key}: ${firstLine.slice(0, 120)}` : firstLine.slice(0, 120);
	return {
		key,
		summary,
		description: trimmed,
		source: key || url ? 'mixed' : 'paste',
		url,
		jiraFetched: false,
	};
}

export function looksLikeFreshTicketInput(input: string): boolean {
	const trimmed = input.trim();
	if (!trimmed) {
		return false;
	}
	const key = extractJiraKey(trimmed);
	if (key && looksLikeBareKey(trimmed, key)) {
		return true;
	}
	const url = extractJiraUrl(trimmed);
	if (url && /atlassian\.net/i.test(url)) {
		return trimmed.replace(url, '').trim().length < 8;
	}
	return false;
}

function looksLikeBareKey(input: string, key: string): boolean {
	return input.trim().toUpperCase() === key.toUpperCase();
}
