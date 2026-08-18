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
	assigneeEmail?: string;
	assigneeAccountId?: string;
}

const accountIdCache = new Map<string, string>();

async function resolveAccountIdByEmail(
	config: TaskSimplyConfig
): Promise<string | undefined> {
	const email = config.jiraEmail.trim().toLowerCase();
	if (!email) {
		return undefined;
	}
	const cached = accountIdCache.get(email);
	if (cached) {
		return cached;
	}

	// Prefer exact email query; Jira Cloud returns accountId (not username)
	const response = await jiraFetch(
		config,
		`/rest/api/3/user/search?query=${encodeURIComponent(email)}&maxResults=10`
	);
	if (!response.ok) {
		return undefined;
	}

	const users = (await response.json()) as Array<{
		accountId?: string;
		emailAddress?: string;
		displayName?: string;
		active?: boolean;
	}>;

	const exact =
		users.find(
			(u) => (u.emailAddress ?? '').toLowerCase() === email && u.accountId
		) ?? users.find((u) => u.accountId && u.active !== false);

	if (!exact?.accountId) {
		return undefined;
	}

	accountIdCache.set(email, exact.accountId);
	return exact.accountId;
}

async function assignIssue(
	config: TaskSimplyConfig,
	issueKey: string,
	accountId: string
): Promise<boolean> {
	const response = await jiraFetch(
		config,
		`/rest/api/3/issue/${encodeURIComponent(issueKey)}/assignee`,
		{
			method: 'PUT',
			body: JSON.stringify({ accountId }),
		}
	);
	return response.ok || response.status === 204;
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
	const accountId = await resolveAccountIdByEmail(config);

	const fields: Record<string, unknown> = {
		project: { key: projectKey },
		parent: { key: parent },
		summary,
		description,
		issuetype: { id: issueType.id },
	};
	if (accountId) {
		fields.assignee = { accountId };
	}

	const response = await jiraFetch(config, '/rest/api/3/issue', {
		method: 'POST',
		body: JSON.stringify({ fields }),
	});

	if (!response.ok) {
		// Some projects disallow assignee on create — retry without it, then assign
		const body = await response.text();
		const assigneeBlocked =
			Boolean(accountId) &&
			(/assignee/i.test(body) || response.status === 400);

		if (!assigneeBlocked) {
			throw new Error(`Jira create failed (${response.status}): ${body.slice(0, 400)}`);
		}

		const retryFields = { ...fields };
		delete retryFields.assignee;
		const retry = await jiraFetch(config, '/rest/api/3/issue', {
			method: 'POST',
			body: JSON.stringify({ fields: retryFields }),
		});
		if (!retry.ok) {
			const retryBody = await retry.text();
			throw new Error(
				`Jira create failed (${retry.status}): ${retryBody.slice(0, 400)}`
			);
		}

		const created = (await retry.json()) as { id: string; key: string; self: string };
		let assigned = false;
		if (accountId) {
			assigned = await assignIssue(config, created.key, accountId);
		}
		return {
			id: created.id,
			key: created.key,
			self: created.self,
			browseUrl: `${config.jiraBaseUrl}/browse/${created.key}`,
			assigneeEmail: assigned ? config.jiraEmail : undefined,
			assigneeAccountId: assigned ? accountId : undefined,
		};
	}

	const data = (await response.json()) as { id: string; key: string; self: string };

	// Ensure assignment even if create ignored assignee
	if (accountId) {
		await assignIssue(config, data.key, accountId);
	}

	return {
		id: data.id,
		key: data.key,
		self: data.self,
		browseUrl: `${config.jiraBaseUrl}/browse/${data.key}`,
		assigneeEmail: accountId ? config.jiraEmail : undefined,
		assigneeAccountId: accountId,
	};
}
