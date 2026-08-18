import * as vscode from 'vscode';
import {
	clearJiraCredentials,
	clearOpenAiApiKey,
	ensureSetup,
	setJiraCredentials,
	setOpenAiApiKey,
} from './config';
import { SidebarProvider } from './sidebarProvider';

export function activate(context: vscode.ExtensionContext) {
	const sidebar = new SidebarProvider(context);

	context.subscriptions.push(
		vscode.window.registerWebviewViewProvider(SidebarProvider.viewType, sidebar, {
			webviewOptions: { retainContextWhenHidden: true },
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tasksimply.openPanel', async () => {
			await sidebar.openEditorChat();
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tasksimply.run', async () => {
			await sidebar.runFromCommand();
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tasksimply.copyResult', async () => {
			await sidebar.copyLast();
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tasksimply.copyReport', async () => {
			await sidebar.copyReport();
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tasksimply.setApiKey', async () => {
			await setOpenAiApiKey(context);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tasksimply.clearApiKey', async () => {
			await clearOpenAiApiKey(context);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tasksimply.setJiraCredentials', async () => {
			await setJiraCredentials(context);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tasksimply.clearJiraCredentials', async () => {
			await clearJiraCredentials(context);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tasksimply.setup', async () => {
			await ensureSetup(context, { force: true });
		})
	);

	const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
	status.text = '$(comment-discussion) TaskSimply';
	status.tooltip = 'Open TaskSimply chat';
	status.command = 'tasksimply.openPanel';
	status.show();
	context.subscriptions.push(status);

	// First-run / missing credentials prompt (non-blocking)
	void ensureSetup(context);

	console.log('TaskSimply activated');
}

export function deactivate() {}
