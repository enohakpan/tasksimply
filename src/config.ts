import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { TaskSimplyConfig } from './types';

export const SECRET_OPENAI_API_KEY = 'tasksimply.openaiApiKey';
export const SECRET_JIRA_API_TOKEN = 'tasksimply.jiraApiToken';
const GLOBAL_JIRA_BASE_URL = 'tasksimply.jiraBaseUrl';
const GLOBAL_JIRA_EMAIL = 'tasksimply.jiraEmail';
const GLOBAL_SETUP_DONE = 'tasksimply.setupPrompted';

function parseEnvFile(filePath: string): Record<string, string> {
	if (!fs.existsSync(filePath)) {
		return {};
	}

	const result: Record<string, string> = {};
	const text = fs.readFileSync(filePath, 'utf8');
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith('#')) {
			continue;
		}
		const eq = line.indexOf('=');
		if (eq <= 0) {
			continue;
		}
		const key = line.slice(0, eq).trim();
		let value = line.slice(eq + 1).trim();
		if (
			(value.startsWith('"') && value.endsWith('"')) ||
			(value.startsWith("'") && value.endsWith("'"))
		) {
			value = value.slice(1, -1);
		}
		result[key] = value;
	}
	return result;
}

function firstNonEmpty(...values: Array<string | undefined | null>): string {
	for (const value of values) {
		if (value && value.trim()) {
			return value.trim();
		}
	}
	return '';
}

export function hasJiraConfig(config: TaskSimplyConfig): boolean {
	return Boolean(config.jiraBaseUrl && config.jiraEmail && config.jiraApiToken);
}

export async function loadConfig(
	context: vscode.ExtensionContext
): Promise<TaskSimplyConfig> {
	const cfg = vscode.workspace.getConfiguration('tasksimply');
	const secretKey = await context.secrets.get(SECRET_OPENAI_API_KEY);
	const secretJiraToken = await context.secrets.get(SECRET_JIRA_API_TOKEN);
	const storedBase = context.globalState.get<string>(GLOBAL_JIRA_BASE_URL, '');
	const storedEmail = context.globalState.get<string>(GLOBAL_JIRA_EMAIL, '');

	const env = {
		...parseEnvFile(path.join(context.extensionPath, '.env')),
		...parseEnvFile(path.join(process.cwd(), '.env')),
		...(vscode.workspace.workspaceFolders?.[0]
			? parseEnvFile(path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, '.env'))
			: {}),
	};

	return {
		openaiApiKey: firstNonEmpty(
			secretKey,
			cfg.get<string>('openaiApiKey'),
			env.OPENAI_API_KEY,
			process.env.OPENAI_API_KEY
		),
		openaiModel: firstNonEmpty(cfg.get<string>('openaiModel'), 'gpt-4o'),
		jiraBaseUrl: firstNonEmpty(
			storedBase,
			cfg.get<string>('jiraBaseUrl'),
			env.JIRA_BASE_URL,
			process.env.JIRA_BASE_URL
		).replace(/\/$/, ''),
		jiraEmail: firstNonEmpty(
			storedEmail,
			cfg.get<string>('jiraEmail'),
			env.JIRA_EMAIL,
			process.env.JIRA_EMAIL
		),
		jiraApiToken: firstNonEmpty(
			secretJiraToken,
			cfg.get<string>('jiraApiToken'),
			env.JIRA_API_TOKEN,
			process.env.JIRA_API_TOKEN
		),
		gitBaseBranch: firstNonEmpty(
			cfg.get<string>('gitBaseBranch'),
			env.GIT_BASE_BRANCH,
			process.env.GIT_BASE_BRANCH,
			'main'
		),
		enableGithubScan: cfg.get<boolean>('enableGithubScan', true),
		reportReviewerName: firstNonEmpty(
			cfg.get<string>('reportReviewerName'),
			env.REPORT_REVIEWER_NAME,
			process.env.REPORT_REVIEWER_NAME,
			'Luke'
		),
	};
}

export async function setOpenAiApiKey(context: vscode.ExtensionContext): Promise<boolean> {
	const current = await context.secrets.get(SECRET_OPENAI_API_KEY);
	const value = await vscode.window.showInputBox({
		title: 'TaskSimply: OpenAI API Key',
		prompt: 'Stored securely in this editor (works across all workspaces)',
		password: true,
		ignoreFocusOut: true,
		placeHolder: current ? 'Key is set — paste a new key to replace it' : 'sk-...',
		validateInput: (text) => (text.trim() ? undefined : 'API key cannot be empty'),
	});

	if (value === undefined) {
		return false;
	}

	await context.secrets.store(SECRET_OPENAI_API_KEY, value.trim());
	vscode.window.showInformationMessage(
		'TaskSimply: OpenAI API key saved for all workspaces.'
	);
	return true;
}

export async function clearOpenAiApiKey(context: vscode.ExtensionContext): Promise<void> {
	await context.secrets.delete(SECRET_OPENAI_API_KEY);
	vscode.window.showInformationMessage('TaskSimply: OpenAI API key cleared.');
}

export async function setJiraCredentials(
	context: vscode.ExtensionContext
): Promise<boolean> {
	const current = await loadConfig(context);

	const baseUrl = await vscode.window.showInputBox({
		title: 'TaskSimply: Jira Base URL',
		prompt: 'Your Atlassian Cloud site URL',
		ignoreFocusOut: true,
		value: current.jiraBaseUrl || 'https://eassist.atlassian.net',
		placeHolder: 'https://your-org.atlassian.net',
		validateInput: (text) =>
			text.trim().startsWith('http') ? undefined : 'Enter a full https:// URL',
	});
	if (baseUrl === undefined) {
		return false;
	}

	const email = await vscode.window.showInputBox({
		title: 'TaskSimply: Jira Email',
		prompt: 'Atlassian account email used for API access',
		ignoreFocusOut: true,
		value: current.jiraEmail || '',
		placeHolder: 'you@company.com',
		validateInput: (text) => (text.includes('@') ? undefined : 'Enter a valid email'),
	});
	if (email === undefined) {
		return false;
	}

	const token = await vscode.window.showInputBox({
		title: 'TaskSimply: Jira API Token',
		prompt: 'Create at https://id.atlassian.com/manage-profile/security/api-tokens',
		password: true,
		ignoreFocusOut: true,
		placeHolder: current.jiraApiToken
			? 'Token is set — paste a new token to replace it'
			: 'Atlassian API token',
		validateInput: (text) => (text.trim() ? undefined : 'Token cannot be empty'),
	});
	if (token === undefined) {
		return false;
	}

	await context.globalState.update(GLOBAL_JIRA_BASE_URL, baseUrl.trim().replace(/\/$/, ''));
	await context.globalState.update(GLOBAL_JIRA_EMAIL, email.trim());
	await context.secrets.store(SECRET_JIRA_API_TOKEN, token.trim());

	vscode.window.showInformationMessage(
		'TaskSimply: Jira credentials saved for all workspaces.'
	);
	return true;
}

export async function clearJiraCredentials(
	context: vscode.ExtensionContext
): Promise<void> {
	await context.globalState.update(GLOBAL_JIRA_BASE_URL, undefined);
	await context.globalState.update(GLOBAL_JIRA_EMAIL, undefined);
	await context.secrets.delete(SECRET_JIRA_API_TOKEN);
	vscode.window.showInformationMessage('TaskSimply: Jira credentials cleared.');
}

/** Prompt once (or on demand) so installed extension works outside the TaskSimply folder. */
export async function ensureSetup(
	context: vscode.ExtensionContext,
	opts?: { force?: boolean }
): Promise<TaskSimplyConfig> {
	let config = await loadConfig(context);
	const force = Boolean(opts?.force);
	const prompted = context.globalState.get<boolean>(GLOBAL_SETUP_DONE, false);

	if (force || (!config.openaiApiKey && (!prompted || force))) {
		const choice = await vscode.window.showInformationMessage(
			'TaskSimply needs an OpenAI API key to plan and score subtasks.',
			'Set OpenAI Key',
			'Later'
		);
		if (choice === 'Set OpenAI Key') {
			await setOpenAiApiKey(context);
		}
	}

	config = await loadConfig(context);
	if (force || (!hasJiraConfig(config) && (!prompted || force))) {
		const choice = await vscode.window.showInformationMessage(
			'TaskSimply needs Jira credentials to fetch ticket URLs (recommended).',
			'Set Jira Credentials',
			'Later'
		);
		if (choice === 'Set Jira Credentials') {
			await setJiraCredentials(context);
		}
	}

	await context.globalState.update(GLOBAL_SETUP_DONE, true);
	return loadConfig(context);
}
