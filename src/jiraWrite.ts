import { hasJiraAuth } from './jira';
import type { Subtask, TaskSimplyConfig } from './types';

function basicAuth(config: TaskSimplyConfig): string {
	return Buffer.from(`${config.jiraEmail}:${config.jiraApiToken}`).toString('base64');
}

function projectKeyFromIssueKey(issueKey: string): string {
	const match = issueKey.match(/^([A-Z][A-Z0-9]+)-\d+$/i);
	if (!match?.[1]) {
		throw new Error(`Cannot derive project key from ${issueKey}`);
	}
	return match[1].toUpperCase();
}

function textToAdf(text: string): Record<string, unknown> {
	const paragraphs = text
		.split(/\n+/)
		.map((line) => line.trim())
		.filter(Boolean);

	const content =
		paragraphs.length > 0
			? paragraphs.map((line) => ({
					type: 'paragraph',
					content: [{ type: 'text', text: line }],
				}))
			: [
					{
						type: 'paragraph',
						content: [{ type: 'text', text: ' ' }],
					},
				];

	return {
		type: 'doc',
		version: 1,
		content,
	};
}

function buildSubtaskDescription(subtask: Subtask): string {
	const parts = [subtask.description?.trim() || ''];
	if (subtask.where && subtask.where !== 'none found') {
		parts.push(`Where: ${subtask.where}`);
	}
	return parts.filter(Boolean).join('\n\n');
}

async function jiraFetch(
	config: TaskSimplyConfig,
	path: string,
	init?: RequestInit
): Promise<Response> {
	if (!hasJiraAuth(config)) {
		throw new Error(
			'Jira credentials are missing. Run “TaskSimply: Set Jira Credentials”.'
		);
	}
	return fetch(`${config.jiraBaseUrl}${path}`, {
		...init,
		headers: {
			Authorization: `Basic ${basicAuth(config)}`,
			Accept: 'application/json',
			'Content-Type': 'application/json',
			...(init?.headers ?? {}),
		},
	});
}

type JiraIssueType = { id: string; name: string; subtask?: boolean };

function pickSubtaskType(
	types: JiraIssueType[],
	projectKey: string
): { id: string; name: string } {
	const sub =
		types.find((t) => t.subtask) ??
		types.find((t) => /sub[\s-]?task/i.test(t.name));
	if (!sub) {
		throw new Error(
			`No sub-task issue type found in project ${projectKey}. Check Jira project settings.`
		);
	}
	return { id: sub.id, name: sub.name };
}

function normalizeIssueTypes(payload: unknown): JiraIssueType[] {
	if (Array.isArray(payload)) {
		return payload as JiraIssueType[];
	}
	if (payload && typeof payload === 'object') {
		const obj = payload as {
			issueTypes?: JiraIssueType[];
			issuetypes?: JiraIssueType[];
			values?: JiraIssueType[];
			projects?: Array<{ issuetypes?: JiraIssueType[]; issueTypes?: JiraIssueType[] }>;
		};
		if (Array.isArray(obj.issueTypes)) {
			return obj.issueTypes;
		}
		if (Array.isArray(obj.issuetypes)) {
			return obj.issuetypes;
		}
		if (Array.isArray(obj.values)) {
			return obj.values;
		}
		const fromProject =
			obj.projects?.[0]?.issuetypes ?? obj.projects?.[0]?.issueTypes;
		if (Array.isArray(fromProject)) {
			return fromProject;
		}
	}
	return [];
}

async function resolveSubtaskIssueTypeId(
	config: TaskSimplyConfig,
	projectKey: string
): Promise<{ id: string; name: string }> {
	const response = await jiraFetch(
		config,
		`/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes`
	);

	if (response.ok) {
		const payload = await response.json();
		const types = normalizeIssueTypes(payload);
		if (types.length > 0) {
			return pickSubtaskType(types, projectKey);
		}
	}

	// Fallback: older createmeta
	const legacy = await jiraFetch(
		config,
		`/rest/api/3/issue/createmeta?projectKeys=${encodeURIComponent(projectKey)}&expand=projects.issuetypes`
	);
	if (legacy.ok) {
		const payload = await legacy.json();
		const types = normalizeIssueTypes(payload);
		if (types.length > 0) {
			return pickSubtaskType(types, projectKey);
		}
	}

	// Last resort: project issue types endpoint
	const projectTypes = await jiraFetch(
		config,
		`/rest/api/3/project/${encodeURIComponent(projectKey)}`
	);
	if (projectTypes.ok) {
		const data = (await projectTypes.json()) as {
			issueTypes?: JiraIssueType[];
		};
		const types = normalizeIssueTypes(data.issueTypes ?? data);
		if (types.length > 0) {
			return pickSubtaskType(types, projectKey);
		}
	}

	const body = response.ok ? '' : await response.text();
	throw new Error(
		`Could not load Jira sub-task types for ${projectKey}${
			body ? ` (${response.status}): ${body.slice(0, 240)}` : ''
		}`
	);
}

export interface CreatedJiraSubtask {
	key: string;
	id: string;
	self: string;
	browseUrl: string;
}

export async function createJiraSubtask(
	config: TaskSimplyConfig,
	parentKey: string,
	subtask: Subtask
): Promise<CreatedJiraSubtask> {
	const parent = parentKey.trim().toUpperCase();
	if (!parent) {
		throw new Error('Missing parent Jira ticket key. Fetch/paste a ticket URL first.');
	}

	const summary = (subtask.title || '').trim();
	if (!summary) {
		throw new Error('Subtask title is empty.');
	}

	const projectKey = projectKeyFromIssueKey(parent);
	const issueType = await resolveSubtaskIssueTypeId(config, projectKey);
	const description = textToAdf(buildSubtaskDescription(subtask));

	const response = await jiraFetch(config, '/rest/api/3/issue', {
		method: 'POST',
		body: JSON.stringify({
			fields: {
				project: { key: projectKey },
				parent: { key: parent },
				summary,
				description,
				issuetype: { id: issueType.id },
			},
		}),
	});

	if (!response.ok) {
		const body = await response.text();
		throw new Error(`Jira create failed (${response.status}): ${body.slice(0, 400)}`);
	}

	const data = (await response.json()) as { id: string; key: string; self: string };
	return {
		id: data.id,
		key: data.key,
		self: data.self,
		browseUrl: `${config.jiraBaseUrl}/browse/${data.key}`,
	};
}
