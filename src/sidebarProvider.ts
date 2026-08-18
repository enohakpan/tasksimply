import * as vscode from 'vscode';
import { analyzeTask } from './agent';
import { loadConfig } from './config';
import {
	collectFileSnippets,
	collectTicketCommits,
} from './evidence';
import { formatForJira, formatSubtask, formatSubtaskDescription, formatSubtaskTitle } from './format';
import { collectGithubChanges } from './github';
import { collectLocalChanges } from './gitLocal';
import { extractJiraKey, getTicketContext, looksLikeFreshTicketInput } from './jira';
import { createJiraSubtask } from './jiraWrite';
import { applySubtaskStatus, attachReportIfComplete, formatCompletionReport, isWorkComplete } from './report';
import { searchRepoHints, searchSymbolHits } from './repoSearch';
import {
	buildVerifiedPaths,
	collectCompanionPaths,
	collectRecentTouchedFiles,
	filterEvidenceByPreference,
} from './pathResolve';
import type { AnalysisCorrection, AnalysisResult, EvidenceBundle, SubtaskStatus, TicketContext } from './types';

interface ChatMessage {
	id: string;
	role: 'user' | 'assistant' | 'system';
	text: string;
	at: number;
	result?: AnalysisResult;
}

type WebviewInbound =
	| { type: 'ready' }
	| { type: 'send'; text: string }
	| { type: 'copy' }
	| { type: 'copySubtask'; index: number; messageId?: string; part?: 'title' | 'description' | 'full' }
	| { type: 'createSubtask'; index: number; messageId?: string }
	| { type: 'copyReport'; messageId?: string }
	| {
			type: 'updateSubtaskStatus';
			index: number;
			status: SubtaskStatus;
			messageId?: string;
	  }
	| { type: 'clear' };

export class SidebarProvider implements vscode.WebviewViewProvider {
	public static readonly viewType = 'tasksimply.sidebar';

	private view?: vscode.WebviewView;
	private panel?: vscode.WebviewPanel;
	private lastResult?: AnalysisResult;
	private lastFormatted = '';
	private lastReportText = '';
	private lastTicket?: TicketContext;
	private lastEvidence?: EvidenceBundle;
	private previousTitles: string[] = [];
	private messages: ChatMessage[] = [];
	private running = false;

	constructor(private readonly context: vscode.ExtensionContext) {
		this.messages = this.context.workspaceState.get<ChatMessage[]>(
			'tasksimply.messages',
			[]
		);
		this.lastFormatted = this.context.workspaceState.get<string>(
			'tasksimply.output',
			''
		);
		this.lastResult = this.context.workspaceState.get<AnalysisResult | undefined>(
			'tasksimply.lastResult'
		);
		this.lastReportText = this.context.workspaceState.get<string>(
			'tasksimply.lastReport',
			this.lastResult?.reportText ?? ''
		);
		this.lastTicket = this.context.workspaceState.get<TicketContext | undefined>(
			'tasksimply.lastTicket'
		);
		this.previousTitles = this.context.workspaceState.get<string[]>(
			'tasksimply.previousTitles',
			[]
		);
	}

	resolveWebviewView(
		webviewView: vscode.WebviewView,
		_context: vscode.WebviewViewResolveContext,
		_token: vscode.CancellationToken
	): void {
		this.view = webviewView;
		webviewView.title = 'TaskSimply';
		webviewView.description = 'Ticket → subtasks';
		this.configureWebview(webviewView.webview);
	}

	async openEditorChat(): Promise<void> {
		if (this.panel) {
			this.panel.reveal(vscode.ViewColumn.Beside, false);
			return;
		}

		this.panel = vscode.window.createWebviewPanel(
			'tasksimply.chat',
			'TaskSimply',
			{ viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: [
					this.context.extensionUri,
					vscode.Uri.joinPath(this.context.extensionUri, 'media'),
				],
			}
		);
		this.panel.iconPath = vscode.Uri.joinPath(
			this.context.extensionUri,
			'media',
			'tasksimply.svg'
		);
		this.configureWebview(this.panel.webview);
		this.panel.onDidDispose(() => {
			this.panel = undefined;
		});
	}

	async runFromCommand(): Promise<void> {
		await this.openEditorChat();
		const lastUser = [...this.messages].reverse().find((m) => m.role === 'user');
		if (lastUser) {
			await this.handleSend(lastUser.text);
		} else {
			vscode.window.showInformationMessage(
				'TaskSimply: paste a Jira URL or task description in the chat, then send.'
			);
		}
	}

	private configureWebview(webview: vscode.Webview): void {
		webview.options = {
			enableScripts: true,
			localResourceRoots: [
				this.context.extensionUri,
				vscode.Uri.joinPath(this.context.extensionUri, 'media'),
			],
		};
		webview.html = this.getHtml(webview);
		webview.onDidReceiveMessage(async (message: WebviewInbound) => {
			switch (message.type) {
				case 'ready':
					this.post({
						type: 'restore',
						messages: this.messages,
						canCopy: Boolean(this.lastFormatted),
						canCopyReport: this.canCopyReportNow(),
						running: this.running,
					});
					break;
				case 'send':
					await this.handleSend(message.text);
					break;
				case 'copy':
					await this.copyLast();
					break;
				case 'copySubtask':
					await this.copySubtask(
						message.index,
						message.messageId,
						message.part ?? 'title'
					);
					break;
				case 'createSubtask':
					await this.createSubtaskInJira(message.index, message.messageId);
					break;
				case 'copyReport':
					await this.copyReport(message.messageId);
					break;
				case 'updateSubtaskStatus':
					await this.updateSubtaskStatus(
						message.index,
						message.status,
						message.messageId
					);
					break;
				case 'clear':
					await this.clearChat();
					break;
			}
		});
	}

	async copyLast(): Promise<void> {
		if (!this.lastFormatted) {
			vscode.window.showWarningMessage('TaskSimply: nothing to copy yet.');
			return;
		}
		await vscode.env.clipboard.writeText(this.lastFormatted);
		vscode.window.showInformationMessage('TaskSimply: copied all subtasks.');
	}

	async copyReport(messageId?: string): Promise<void> {
		let result = this.lastResult;
		if (messageId) {
			const msg = this.messages.find((m) => m.id === messageId && m.result);
			if (msg?.result) {
				result = msg.result;
			}
		}
		let text = result?.reportText || this.lastReportText;
		if (result && !isWorkComplete(result)) {
			vscode.window.showWarningMessage(
				'TaskSimply: mark every subtask completed first — the status report is only generated when the work is complete.'
			);
			return;
		}
		if (result?.report && isWorkComplete(result)) {
			const config = await loadConfig(this.context);
			text = formatCompletionReport(result, config.reportReviewerName);
		}
		if (!text) {
			vscode.window.showWarningMessage(
				'TaskSimply: mark every subtask completed first — the status report is only generated when the work is complete.'
			);
			return;
		}
		await vscode.env.clipboard.writeText(text);
		vscode.window.showInformationMessage('TaskSimply: copied status report.');
	}

	async updateSubtaskStatus(
		index: number,
		status: SubtaskStatus,
		messageId?: string
	): Promise<void> {
		if (status !== 'completed' && status !== 'partial' && status !== 'incomplete') {
			return;
		}

		let result = this.lastResult;
		let messageIndex = -1;
		if (messageId) {
			messageIndex = this.messages.findIndex((m) => m.id === messageId && m.result);
			if (messageIndex >= 0 && this.messages[messageIndex].result) {
				result = this.messages[messageIndex].result;
			}
		}
		if (!result?.subtasks[index]) {
			vscode.window.showWarningMessage('TaskSimply: subtask not found.');
			return;
		}

		const config = await loadConfig(this.context);
		applySubtaskStatus(result, index, status, config.reportReviewerName);
		if (isWorkComplete(result) && this.lastTicket) {
			try {
				result = await attachReportIfComplete(
					this.lastTicket,
					result,
					this.lastEvidence ?? { local: [], github: [] },
					config
				);
			} catch {
				// Keep the fallback report from applySubtaskStatus.
			}
		}
		this.syncResult(result, messageIndex);
		await this.persist();
		this.post({
			type: 'update',
			message:
				messageIndex >= 0
					? this.messages[messageIndex]
					: {
							id: 'result-sync',
							role: 'assistant',
							text: this.lastFormatted,
							at: Date.now(),
							result,
						},
			canCopy: true,
			canCopyReport: this.canCopyReportNow(),
		});
	}

	async copySubtask(
		index: number,
		messageId?: string,
		part: 'title' | 'description' | 'full' = 'title'
	): Promise<void> {
		let result = this.lastResult;
		if (messageId) {
			const msg = this.messages.find((m) => m.id === messageId && m.result);
			if (msg?.result) {
				result = msg.result;
			}
		}
		const subtask = result?.subtasks[index];
		if (!subtask) {
			vscode.window.showWarningMessage('TaskSimply: subtask not found.');
			return;
		}

		let text = '';
		let label = 'subtask';
		if (part === 'title') {
			text = formatSubtaskTitle(subtask);
			label = 'title';
		} else if (part === 'description') {
			text = formatSubtaskDescription(subtask);
			label = 'description';
		} else {
			text = formatSubtask(subtask, index);
			label = 'subtask';
		}

		if (!text) {
			vscode.window.showWarningMessage(`TaskSimply: nothing to copy for ${label}.`);
			return;
		}

		await vscode.env.clipboard.writeText(text);
		vscode.window.showInformationMessage(`TaskSimply: copied ${label}.`);
	}

	async createSubtaskInJira(index: number, messageId?: string): Promise<void> {
		let result = this.lastResult;
		let messageIndex = -1;
		if (messageId) {
			messageIndex = this.messages.findIndex((m) => m.id === messageId && m.result);
			if (messageIndex >= 0 && this.messages[messageIndex].result) {
				result = this.messages[messageIndex].result;
			}
		}
		if (!result) {
			vscode.window.showWarningMessage('TaskSimply: no analysis result to create from.');
			return;
		}

		const subtask = result.subtasks[index];
		if (!subtask) {
			vscode.window.showWarningMessage('TaskSimply: subtask not found.');
			return;
		}
		if (subtask.jiraKey) {
			vscode.window.showInformationMessage(
				`TaskSimply: already created as ${subtask.jiraKey}.`
			);
			return;
		}

		const parentKey = result.parentKey;
		if (!parentKey) {
			vscode.window.showErrorMessage(
				'TaskSimply: no parent Jira key. Open a ticket URL/key first, then create subtasks.'
			);
			return;
		}

		try {
			const config = await loadConfig(this.context);
			if (!(config.jiraBaseUrl && config.jiraEmail && config.jiraApiToken)) {
				const choice = await vscode.window.showErrorMessage(
					'Jira credentials are required to create subtasks.',
					'Set Jira Credentials'
				);
				if (choice === 'Set Jira Credentials') {
					await vscode.commands.executeCommand('tasksimply.setJiraCredentials');
				}
				return;
			}

			const created = await createJiraSubtask(config, parentKey, subtask);
			subtask.jiraKey = created.key;
			subtask.jiraUrl = created.browseUrl;

			this.syncResult(result, messageIndex);
			if (messageIndex >= 0) {
				this.post({
					type: 'update',
					message: this.messages[messageIndex],
					canCopyReport: this.canCopyReportNow(),
				});
			} else {
				this.post({
					type: 'update',
					message: {
						id: 'result-sync',
						role: 'assistant',
						text: formatForJira(result),
						at: Date.now(),
						result,
					},
					canCopyReport: this.canCopyReportNow(),
				});
			}
			await this.persist();

			const assignedTo = created.assigneeEmail
				? ` Assigned to ${created.assigneeEmail}.`
				: '';
			vscode.window.showInformationMessage(
				`TaskSimply: created ${created.key} under ${parentKey}.${assignedTo}`
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			// Re-render so the tick button is usable again after a failed create
			if (messageIndex >= 0) {
				this.post({ type: 'update', message: this.messages[messageIndex] });
			} else if (this.lastResult) {
				this.post({
					type: 'update',
					message: {
						id: 'result-sync',
						role: 'assistant',
						text: formatForJira(this.lastResult),
						at: Date.now(),
						result: this.lastResult,
					},
				});
			}
			vscode.window.showErrorMessage(`TaskSimply: ${message}`);
		}
	}

	private canCopyReportNow(): boolean {
		return Boolean(
			this.lastReportText && this.lastResult && isWorkComplete(this.lastResult)
		);
	}

	private post(message: Record<string, unknown>): void {
		void this.view?.webview.postMessage(message);
		void this.panel?.webview.postMessage(message);
	}

	private async persist(): Promise<void> {
		await this.context.workspaceState.update('tasksimply.messages', this.messages);
		await this.context.workspaceState.update('tasksimply.output', this.lastFormatted);
		await this.context.workspaceState.update('tasksimply.lastResult', this.lastResult);
		await this.context.workspaceState.update('tasksimply.lastReport', this.lastReportText);
		await this.context.workspaceState.update('tasksimply.lastTicket', this.lastTicket);
		await this.context.workspaceState.update(
			'tasksimply.previousTitles',
			this.previousTitles
		);
	}

	private syncResult(result: AnalysisResult, messageIndex: number): void {
		this.lastResult = result;
		this.lastFormatted = formatForJira(result);
		this.lastReportText = result.reportText ?? '';
		if (messageIndex >= 0) {
			this.messages[messageIndex] = {
				...this.messages[messageIndex],
				result,
				text: this.lastFormatted,
			};
		}
	}

	private pushMessage(
		role: ChatMessage['role'],
		text: string,
		result?: AnalysisResult
	): ChatMessage {
		const msg: ChatMessage = {
			id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
			role,
			text,
			at: Date.now(),
			result,
		};
		this.messages.push(msg);
		if (this.messages.length > 40) {
			this.messages = this.messages.slice(-40);
		}
		return msg;
	}

	private async clearChat(): Promise<void> {
		this.messages = [];
		this.lastFormatted = '';
		this.lastResult = undefined;
		this.lastReportText = '';
		this.lastTicket = undefined;
		this.lastEvidence = undefined;
		this.previousTitles = [];
		await this.persist();
		this.post({
			type: 'restore',
			messages: [],
			canCopy: false,
			canCopyReport: false,
			running: false,
		});
	}

	private async handleSend(raw: string): Promise<void> {
		const text = (raw ?? '').trim();
		if (!text) {
			this.post({
				type: 'toast',
				message: this.lastResult
					? 'Reply with a correction, or paste a Jira URL / task description.'
					: 'Paste a Jira URL or task description first.',
			});
			return;
		}
		if (this.running) {
			return;
		}

		this.running = true;
		this.pushMessage('user', text);
		await this.persist();
		this.post({
			type: 'append',
			message: this.messages[this.messages.length - 1],
			running: true,
			canCopy: Boolean(this.lastFormatted),
			canCopyReport: this.canCopyReportNow(),
		});

		const statusId = this.pushMessage(
			'system',
			this.lastResult && this.lastTicket && !looksLikeFreshTicketInput(text)
				? 'Working… applying your correction'
				: 'Working… gathering ticket + scanning git evidence'
		).id;
		await this.persist();
		this.post({
			type: 'append',
			message: this.messages[this.messages.length - 1],
			running: true,
		});

		const updateStatus = async (next: string) => {
			const idx = this.messages.findIndex((m) => m.id === statusId);
			if (idx >= 0) {
				this.messages[idx] = { ...this.messages[idx], text: next };
				this.post({ type: 'update', message: this.messages[idx], running: true });
			}
		};

		try {
			let config = await loadConfig(this.context);
			if (!config.openaiApiKey) {
				const choice = await vscode.window.showErrorMessage(
					'TaskSimply needs an OpenAI API key.',
					'Set API Key'
				);
				if (choice === 'Set API Key') {
					await vscode.commands.executeCommand('tasksimply.setApiKey');
					config = await loadConfig(this.context);
				}
				if (!config.openaiApiKey) {
					throw new Error(
						'Missing OpenAI API key. Run “TaskSimply: Set OpenAI API Key”.'
					);
				}
			}

			const isCorrection = Boolean(
				this.lastResult && this.lastTicket && !looksLikeFreshTicketInput(text)
			);
			let ticket: TicketContext;
			let correction: AnalysisCorrection | undefined;

			if (isCorrection && this.lastTicket && this.lastResult) {
				ticket = this.lastTicket;
				correction = { message: text, previous: this.lastResult };
				await updateStatus('Applying your correction against current evidence…');
			} else {
				const maybeKey = extractJiraKey(text);
				const looksLikeJiraLink =
					/atlassian\.net/i.test(text) || Boolean(maybeKey && text.trim() === maybeKey);
				if (
					looksLikeJiraLink &&
					!(config.jiraBaseUrl && config.jiraEmail && config.jiraApiToken)
				) {
					const choice = await vscode.window.showErrorMessage(
						'Jira credentials are required to fetch this ticket URL/key.',
						'Set Jira Credentials'
					);
					if (choice === 'Set Jira Credentials') {
						await vscode.commands.executeCommand('tasksimply.setJiraCredentials');
						config = await loadConfig(this.context);
					}
				}

				ticket = await getTicketContext(text, config);
				const lastKey = this.context.workspaceState.get<string>('tasksimply.lastTicketKey');
				if (ticket.key && ticket.key !== lastKey) {
					this.previousTitles = [];
					await this.context.workspaceState.update(
						'tasksimply.lastTicketKey',
						ticket.key
					);
				}

				const ticketBits = [
					ticket.key,
					ticket.status,
					ticket.jiraFetched ? 'fetched from Jira' : undefined,
				]
					.filter(Boolean)
					.join(' · ');
				await updateStatus(
					`Ticket ready${ticketBits ? ` (${ticketBits})` : ''}. Scanning local git…`
				);
			}

			const local = await collectLocalChanges(config.gitBaseBranch);
			await updateStatus(
				local.length > 0
					? `Found ${local.length} git repo(s): ${local.map((r) => r.label).join(', ')}. Searching…`
					: 'No nested git repos detected yet — searching workspace folders…'
			);

			const repoHints = await searchRepoHints(ticket);
			await updateStatus(
				`Found ${repoHints.length} candidate file(s). Scanning symbols…`
			);

			const symbolHits = await searchSymbolHits(ticket);
			await updateStatus(
				`Found ${symbolHits.length} symbol hit(s). Checking recent git touches…`
			);

			const recentTouched = await collectRecentTouchedFiles(ticket);
			const companions = await collectCompanionPaths(ticket);
			const ticketCommits = await collectTicketCommits(ticket.key);
			const fileSnippets = await collectFileSnippets(
				repoHints,
				ticket,
				symbolHits,
				14
			);
			await updateStatus(
				`Verified recent touches: ${recentTouched.length}, companions: ${companions.length}. Checking GitHub…`
			);

			const github = await collectGithubChanges(local, config.enableGithubScan);
			await updateStatus(
				correction
					? 'Asking the agent to revise subtasks from your correction…'
					: 'Asking the agent to plan + locate + score subtasks…'
			);

			const rawEvidence = {
				local,
				github,
				repoHints,
				ticketCommits,
				fileSnippets,
				symbolHits,
			};
			const evidence = filterEvidenceByPreference(ticket, rawEvidence);
			const verifiedPaths = buildVerifiedPaths(
				ticket,
				evidence,
				recentTouched,
				companions
			);

			let result = await analyzeTask(
				ticket,
				evidence,
				config,
				this.previousTitles,
				verifiedPaths,
				correction
			);
			result = preserveJiraKeys(correction?.previous ?? this.lastResult, result);
			if (isWorkComplete(result)) {
				await updateStatus('Work looks complete — writing your status report…');
			}
			try {
				result = await attachReportIfComplete(ticket, result, evidence, config);
			} catch {
				// Subtasks still stand if report drafting fails.
			}
			const formatted = formatForJira(result);

			this.lastTicket = ticket;
			this.lastEvidence = evidence;
			this.lastResult = result;
			this.lastFormatted = formatted;
			this.lastReportText = result.reportText ?? '';
			this.previousTitles = result.subtasks.map((s) => s.title);

			const idx = this.messages.findIndex((m) => m.id === statusId);
			const assistant: ChatMessage = {
				id: statusId,
				role: 'assistant',
				text: formatted,
				at: Date.now(),
				result,
			};
			if (idx >= 0) {
				this.messages[idx] = assistant;
			} else {
				this.messages.push(assistant);
			}

			await this.persist();
			this.running = false;
			this.post({
				type: 'update',
				message: assistant,
				running: false,
				canCopy: true,
				canCopyReport: this.canCopyReportNow(),
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const idx = this.messages.findIndex((m) => m.id === statusId);
			const errMsg: ChatMessage = {
				id: statusId,
				role: 'system',
				text: `Error: ${message}`,
				at: Date.now(),
			};
			if (idx >= 0) {
				this.messages[idx] = errMsg;
			} else {
				this.messages.push(errMsg);
			}
			await this.persist();
			this.running = false;
			this.post({
				type: 'update',
				message: errMsg,
				running: false,
				canCopy: Boolean(this.lastFormatted),
				canCopyReport: this.canCopyReportNow(),
			});
		}
	}

	private getHtml(webview: vscode.Webview): string {
		const nonce = getNonce();
		const iconUri = webview.asWebviewUri(
			vscode.Uri.joinPath(this.context.extensionUri, 'media', 'tasksimply.svg')
		);

		return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>TaskSimply</title>
  <style>
    :root {
      color-scheme: light dark;
      --radius: 10px;
      --user-bg: var(--vscode-button-background);
      --user-fg: var(--vscode-button-foreground);
      --bot-bg: var(--vscode-editorWidget-background, var(--vscode-sideBar-background, var(--vscode-editor-background)));
      --bot-fg: var(--vscode-foreground);
      --sys-fg: var(--vscode-descriptionForeground);
      /* Avoid VS Code accent/focus borders (often bright blue/cyan) */
      --border: color-mix(in srgb, var(--vscode-foreground) 16%, transparent);
      --border-strong: color-mix(in srgb, var(--vscode-foreground) 28%, transparent);
      --chip-bg: var(--vscode-button-secondaryBackground, color-mix(in srgb, var(--vscode-foreground) 10%, transparent));
      --chip-fg: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
    }
    * { box-sizing: border-box; }
    html, body {
      height: 100%;
      margin: 0;
      background: var(--vscode-editor-background, var(--vscode-sideBar-background));
      color: var(--vscode-foreground);
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
    }
    .app { display: flex; flex-direction: column; height: 100%; min-height: 100vh; }
    header {
      display: flex; align-items: center; gap: 8px;
      padding: 10px 12px 8px; border-bottom: 1px solid var(--border);
    }
    header img { width: 18px; height: 18px; opacity: 0.9; }
    header .title { font-weight: 600; font-size: 13px; }
    header .spacer { flex: 1; }
    header button, .chip-btn {
      border: none; background: transparent; color: var(--vscode-foreground);
      opacity: 0.8; cursor: pointer; font-size: 11px; padding: 4px 6px; border-radius: 4px;
    }
    header button:hover, .chip-btn:hover { opacity: 1; background: var(--vscode-toolbar-hoverBackground); }
    header button:disabled { opacity: 0.45; cursor: default; }
    #thread {
      flex: 1; overflow-y: auto; padding: 12px;
      display: flex; flex-direction: column; gap: 10px; padding-bottom: 140px;
    }
    .empty {
      margin: auto; text-align: center; max-width: 260px; opacity: 0.8;
      line-height: 1.4; font-size: 12px;
    }
    .empty strong { display: block; margin-bottom: 6px; font-size: 13px; opacity: 1; }
    .bubble {
      max-width: 100%; padding: 8px 10px; border-radius: var(--radius);
      white-space: pre-wrap; word-break: break-word; line-height: 1.4; font-size: 12px;
    }
    .bubble.user {
      align-self: flex-end; background: var(--user-bg); color: var(--user-fg);
      border-bottom-right-radius: 4px;
    }
    .bubble.system {
      align-self: center; background: transparent; color: var(--sys-fg);
      font-size: 11px; padding: 2px 6px;
    }
    .bubble.system.error { color: var(--vscode-errorForeground); }
    .result-card {
      align-self: stretch; background: var(--bot-bg); color: var(--bot-fg);
      border: 1px solid var(--border); border-radius: var(--radius); padding: 10px;
      box-shadow: none;
    }
    .result-card h2 {
      margin: 0 0 10px; font-size: 13px; font-weight: 600; line-height: 1.35;
    }
    .subtask {
      border-top: 1px solid var(--border); padding: 10px 0 8px;
    }
    .subtask:first-of-type { border-top: none; padding-top: 0; }
    .subtask-head {
      display: flex; align-items: flex-start; gap: 8px; justify-content: space-between;
    }
    .subtask-title {
      font-size: 12px; font-weight: 600; line-height: 1.35; flex: 1;
    }
    .status {
      display: inline-block; font-size: 10px; font-weight: 700; letter-spacing: 0.02em;
      padding: 1px 5px; border-radius: 4px; margin-right: 6px; vertical-align: middle;
    }
    .status.completed {
      background: color-mix(in srgb, var(--vscode-testing-iconPassed, #3fb950) 22%, transparent);
      color: var(--vscode-testing-iconPassed, #3fb950);
    }
    .status.partial {
      background: color-mix(in srgb, var(--vscode-editorWarning-foreground, #d29922) 22%, transparent);
      color: var(--vscode-editorWarning-foreground, #d29922);
    }
    .status.incomplete {
      background: color-mix(in srgb, var(--vscode-descriptionForeground) 18%, transparent);
      color: var(--vscode-descriptionForeground);
    }
    .status-select {
      border: 1px solid transparent;
      cursor: pointer;
      font-family: inherit;
      max-width: 118px;
    }
    .status-select:hover { filter: brightness(1.08); }
    .status-select:focus { outline: 1px solid var(--vscode-focusBorder); }
    .status-edited {
      font-size: 9px; font-weight: 600; letter-spacing: 0.02em;
      opacity: 0.7; margin-left: 4px; text-transform: uppercase;
    }
    .report-block {
      margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border);
    }
    .report-head {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      margin-bottom: 8px;
    }
    .report-block h3 {
      margin: 0; font-size: 12px; font-weight: 600;
    }
    .report-text {
      white-space: pre-wrap; word-break: break-word;
      font-size: 12px; line-height: 1.45;
      padding: 8px; border-radius: 8px;
      border: 1px solid var(--border);
      background: color-mix(in srgb, var(--vscode-foreground) 4%, transparent);
    }
    .copy-one {
      border: 1px solid var(--border);
      border-radius: 6px; padding: 4px 8px; font-size: 11px; cursor: pointer;
      background: var(--chip-bg);
      color: var(--chip-fg); white-space: nowrap;
    }
    .copy-row {
      display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; align-items: center;
    }
    .tick-one {
      border: 1px solid var(--border-strong);
      border-radius: 6px;
      width: 28px; height: 28px;
      padding: 0;
      cursor: pointer;
      background: var(--chip-bg);
      color: var(--chip-fg);
      font-size: 14px;
      line-height: 1;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .tick-one:hover { filter: brightness(1.08); }
    .tick-one.created {
      background: color-mix(in srgb, var(--vscode-testing-iconPassed, #3fb950) 22%, transparent);
      border-color: color-mix(in srgb, var(--vscode-testing-iconPassed, #3fb950) 45%, transparent);
      color: var(--vscode-testing-iconPassed, #3fb950);
      cursor: default;
    }
    .tick-one:disabled { opacity: 0.55; cursor: default; }
    .jira-created {
      font-size: 11px; opacity: 0.85;
    }
    .meta-line {
      margin: 5px 0 0; font-size: 11.5px; line-height: 1.4; opacity: 0.92;
    }
    .meta-line .label { opacity: 0.7; margin-right: 4px; }
    .coverage {
      margin-top: 8px; font-size: 11px; opacity: 0.8;
      display: flex; gap: 8px; align-items: center; flex-wrap: wrap;
    }
    .composer {
      position: sticky; bottom: 0; border-top: 1px solid var(--border);
      background: var(--vscode-editor-background, var(--vscode-sideBar-background));
      padding: 8px 10px 10px; display: grid; grid-template-columns: 1fr auto;
      gap: 8px; align-items: end;
    }
    textarea {
      width: 100%; min-height: 72px; max-height: 160px; resize: vertical;
      border-radius: 8px; border: 1px solid var(--vscode-input-border, transparent);
      background: var(--vscode-input-background); color: var(--vscode-input-foreground);
      padding: 8px; font-family: var(--vscode-font-family); font-size: 12px; line-height: 1.35;
    }
    textarea:focus { outline: 1px solid var(--vscode-focusBorder); }
    #sendBtn {
      border: none; border-radius: 8px; padding: 10px 12px; cursor: pointer;
      background: var(--vscode-button-background); color: var(--vscode-button-foreground);
      font-weight: 600; min-width: 56px;
    }
    #sendBtn:disabled { opacity: 0.55; cursor: default; }
    .hint { grid-column: 1 / -1; font-size: 10.5px; opacity: 0.65; margin-top: -2px; }
  </style>
</head>
<body>
  <div class="app">
    <header>
      <img src="${iconUri}" alt="" />
      <div class="title">TaskSimply</div>
      <div class="spacer"></div>
      <button id="copyBtn" title="Copy all subtasks" disabled>Copy all</button>
      <button id="copyReportBtn" title="Copy status report" disabled>Copy report</button>
      <button id="clearBtn" title="Clear chat">Clear</button>
    </header>
    <div id="thread"></div>
    <div class="composer">
      <textarea id="input" placeholder="Paste a Jira URL, or reply with a correction…"></textarea>
      <button id="sendBtn">Send</button>
      <div class="hint">Enter to send · Shift+Enter for newline · reply after a result to correct subtasks or statuses</div>
    </div>
  </div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const thread = document.getElementById('thread');
    const input = document.getElementById('input');
    const sendBtn = document.getElementById('sendBtn');
    const copyBtn = document.getElementById('copyBtn');
    const copyReportBtn = document.getElementById('copyReportBtn');
    const clearBtn = document.getElementById('clearBtn');
    let running = false;
    let messages = [];

    function escapeHtml(s) {
      return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function setRunning(next) {
      running = next;
      sendBtn.disabled = running;
      sendBtn.textContent = running ? '…' : 'Send';
    }

    function renderEmpty() {
      thread.innerHTML = '<div class="empty"><strong>Chat with TaskSimply</strong>Paste a Jira ticket URL or task description. I’ll break it into subtasks and score them. Change a status yourself, or reply in chat if a subtask is wrong — the status report only appears once everything is completed.</div>';
    }

    function statusClass(status) {
      const s = String(status || 'incomplete').toLowerCase();
      if (s === 'completed') return 'completed';
      if (s === 'partial') return 'partial';
      return 'incomplete';
    }

    function statusSelectHtml(st, index, messageId) {
      const current = statusClass(st.status);
      const options = ['completed', 'partial', 'incomplete'].map((s) => {
        const selected = s === current ? ' selected' : '';
        return '<option value="' + s + '"' + selected + '>' + s.toUpperCase() + '</option>';
      }).join('');
      const edited = st.statusSource === 'user'
        ? '<span class="status-edited" title="You changed this status">edited</span>'
        : '';
      return (
        '<select class="status status-select ' + current + '" data-status-index="' + index +
        '" data-message-id="' + escapeHtml(messageId) + '" title="Change status">' +
        options + '</select>' + edited
      );
    }

    function reportHtml(result, messageId) {
      const coverage = result.coverage || {};
      const complete = coverage.total > 0 && coverage.complete === coverage.total;
      const text = complete ? (result.reportText || '') : '';
      if (!text) return '';
      return (
        '<div class="report-block">' +
          '<div class="report-head">' +
            '<h3>Status report</h3>' +
            '<button class="copy-one" data-copy-report="1" data-message-id="' + escapeHtml(messageId) + '">Copy report</button>' +
          '</div>' +
          '<div class="report-text">' + escapeHtml(text) + '</div>' +
        '</div>'
      );
    }

    function resultHtml(msg) {
      const result = msg.result;
      if (!result) {
        return '<div class="bubble assistant">' + escapeHtml(msg.text || '') + '</div>';
      }
      const items = (result.subtasks || []).map((st, index) => {
        const id = escapeHtml(msg.id);
        const created = Boolean(st.jiraKey);
        const tickLabel = created ? '✓' : '✓';
        const tickTitle = created
          ? ('Created as ' + (st.jiraKey || ''))
          : 'Create this subtask in Jira';
        const tickClass = 'tick-one' + (created ? ' created' : '');
        const createdHtml = created
          ? ('<span class="jira-created">' + escapeHtml(st.jiraKey || '') + '</span>')
          : '';
        return (
          '<div class="subtask">' +
            '<div class="subtask-head">' +
              '<div class="subtask-title">' +
                statusSelectHtml(st, index, msg.id) +
                escapeHtml((index + 1) + '. ' + (st.title || '')) +
              '</div>' +
            '</div>' +
            '<div class="meta-line"><span class="label">Description:</span>' + escapeHtml(st.description || '') + '</div>' +
            '<div class="meta-line"><span class="label">Where:</span>' + escapeHtml(st.where || 'none found') + '</div>' +
            '<div class="meta-line"><span class="label">Evidence:</span>' + escapeHtml(st.evidence || 'none found') + '</div>' +
            '<div class="copy-row">' +
              '<button class="' + tickClass + '" data-create-index="' + index + '" data-message-id="' + id + '" title="' + escapeHtml(tickTitle) + '"' + (created ? ' disabled' : '') + '>' + tickLabel + '</button>' +
              createdHtml +
              '<button class="copy-one" data-copy-index="' + index + '" data-message-id="' + id + '" data-copy-part="title">Copy title</button>' +
              '<button class="copy-one" data-copy-index="' + index + '" data-message-id="' + id + '" data-copy-part="description">Copy description</button>' +
            '</div>' +
          '</div>'
        );
      }).join('');

      const coverage = result.coverage || {};
      return (
        '<div class="result-card" data-id="' + escapeHtml(msg.id) + '">' +
          '<h2>Ticket: ' + escapeHtml(result.ticketTitle || '') + '</h2>' +
          items +
          '<div class="coverage">' +
            '<span>Coverage: ' + (coverage.complete || 0) + '/' + (coverage.total || 0) + ' complete</span>' +
            '<button class="chip-btn" id="copyAllInline">Copy all</button>' +
          '</div>' +
          (result.notes ? '<div class="meta-line"><span class="label">Notes:</span>' + escapeHtml(result.notes) + '</div>' : '') +
          reportHtml(result, msg.id) +
        '</div>'
      );
    }

    function bubbleHtml(msg) {
      if (msg.role === 'assistant') {
        return resultHtml(msg);
      }
      const isError = msg.role === 'system' && String(msg.text || '').startsWith('Error:');
      const cls = 'bubble ' + msg.role + (isError ? ' error' : '');
      return '<div class="' + cls + '" data-id="' + escapeHtml(msg.id) + '">' + escapeHtml(msg.text || '') + '</div>';
    }

    function bindCopyButtons() {
      thread.querySelectorAll('[data-copy-index]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const index = Number(btn.getAttribute('data-copy-index'));
          const messageId = btn.getAttribute('data-message-id') || '';
          const part = btn.getAttribute('data-copy-part') || 'title';
          vscode.postMessage({ type: 'copySubtask', index, messageId, part });
        });
      });
      thread.querySelectorAll('[data-create-index]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (btn.disabled) return;
          const index = Number(btn.getAttribute('data-create-index'));
          const messageId = btn.getAttribute('data-message-id') || '';
          btn.disabled = true;
          vscode.postMessage({ type: 'createSubtask', index, messageId });
        });
      });
      thread.querySelectorAll('[data-status-index]').forEach((el) => {
        el.addEventListener('change', () => {
          const index = Number(el.getAttribute('data-status-index'));
          const messageId = el.getAttribute('data-message-id') || '';
          vscode.postMessage({ type: 'updateSubtaskStatus', index, messageId, status: el.value });
        });
      });
      thread.querySelectorAll('[data-copy-report]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const messageId = btn.getAttribute('data-message-id') || '';
          vscode.postMessage({ type: 'copyReport', messageId });
        });
      });
      const all = document.getElementById('copyAllInline');
      if (all) {
        all.onclick = () => vscode.postMessage({ type: 'copy' });
      }
    }

    function renderAll() {
      if (!messages.length) {
        renderEmpty();
        return;
      }
      thread.innerHTML = messages.map(bubbleHtml).join('');
      bindCopyButtons();
      thread.scrollTop = thread.scrollHeight;
    }

    function upsertMessage(msg) {
      const i = messages.findIndex(m => m.id === msg.id);
      if (i >= 0) messages[i] = msg;
      else messages.push(msg);
      renderAll();
    }

    function send() {
      const text = input.value.trim();
      if (!text || running) return;
      setRunning(true);
      vscode.postMessage({ type: 'send', text });
      input.value = '';
    }

    sendBtn.addEventListener('click', send);
    copyBtn.addEventListener('click', () => vscode.postMessage({ type: 'copy' }));
    copyReportBtn.addEventListener('click', () => vscode.postMessage({ type: 'copyReport' }));
    clearBtn.addEventListener('click', () => vscode.postMessage({ type: 'clear' }));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        send();
      }
    });

    window.addEventListener('message', (event) => {
      const msg = event.data || {};
      if (msg.type === 'restore') {
        messages = msg.messages || [];
        copyBtn.disabled = !msg.canCopy;
        copyReportBtn.disabled = !msg.canCopyReport;
        setRunning(Boolean(msg.running));
        renderAll();
        return;
      }
      if (msg.type === 'append' || msg.type === 'update') {
        if (msg.message) upsertMessage(msg.message);
        if (typeof msg.running === 'boolean') setRunning(msg.running);
        if (typeof msg.canCopy === 'boolean') copyBtn.disabled = !msg.canCopy;
        if (typeof msg.canCopyReport === 'boolean') copyReportBtn.disabled = !msg.canCopyReport;
        return;
      }
      if (msg.type === 'toast') {
        upsertMessage({ id: 'toast-' + Date.now(), role: 'system', text: msg.message || '', at: Date.now() });
      }
    });

    renderEmpty();
    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
	}
}

function preserveJiraKeys(
	previous: AnalysisResult | undefined,
	next: AnalysisResult
): AnalysisResult {
	if (!previous) {
		return next;
	}
	for (const subtask of next.subtasks) {
		if (subtask.jiraKey) {
			continue;
		}
		const match = previous.subtasks.find(
			(item) =>
				Boolean(item.jiraKey) &&
				item.title.trim().toLowerCase() === subtask.title.trim().toLowerCase()
		);
		if (match) {
			subtask.jiraKey = match.jiraKey;
			subtask.jiraUrl = match.jiraUrl;
		}
	}
	return next;
}

function getNonce(): string {
	const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	let value = '';
	for (let i = 0; i < 32; i++) {
		value += chars.charAt(Math.floor(Math.random() * chars.length));
	}
	return value;
}
