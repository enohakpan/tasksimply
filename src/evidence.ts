import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { FileSnippet, TicketCommitHit, TicketContext } from './types';
import type { RepoFileHint } from './repoSearch';

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<string> {
	const { stdout } = await execFileAsync('git', args, {
		cwd,
		maxBuffer: 4 * 1024 * 1024,
		windowsHide: true,
	});
	return stdout.trim();
}

async function findGitRoot(startPath: string): Promise<string | undefined> {
	let current = startPath;
	while (true) {
		if (fs.existsSync(path.join(current, '.git'))) {
			return current;
		}
		const parent = path.dirname(current);
		if (parent === current) {
			return undefined;
		}
		current = parent;
	}
}

export async function collectTicketCommits(
	ticketKey?: string
): Promise<TicketCommitHit[]> {
	if (!ticketKey) {
		return [];
	}

	const folders = vscode.workspace.workspaceFolders ?? [];
	const hits: TicketCommitHit[] = [];

	for (const folder of folders) {
		const root = await findGitRoot(folder.uri.fsPath);
		if (!root) {
			continue;
		}
		const repo = path.basename(root);
		try {
			const log = await runGit(root, [
				'log',
				'--all',
				'--oneline',
				'--no-decorate',
				`--grep=${ticketKey}`,
				'-n',
				'30',
				'-i',
			]);
			const commits = log
				.split(/\r?\n/)
				.map((l) => l.trim())
				.filter(Boolean);

			let files: string[] = [];
			if (commits.length > 0) {
				const nameOnly = await runGit(root, [
					'log',
					'--all',
					'--name-only',
					'--pretty=format:',
					`--grep=${ticketKey}`,
					'-n',
					'30',
					'-i',
				]);
				files = [
					...new Set(
						nameOnly
							.split(/\r?\n/)
							.map((l) => l.trim().replace(/\\/g, '/'))
							.filter(Boolean)
					),
				].slice(0, 40);
			}

			if (commits.length > 0 || files.length > 0) {
				hits.push({ repo, commits, files });
			}
		} catch {
			// ignore repos without history access
		}
	}

	return hits;
}

export async function collectFileSnippets(
	hints: RepoFileHint[],
	limit = 8
): Promise<FileSnippet[]> {
	const folders = vscode.workspace.workspaceFolders ?? [];
	const byRepo = new Map(folders.map((f) => [path.basename(f.uri.fsPath), f]));
	const snippets: FileSnippet[] = [];

	for (const hint of hints.slice(0, limit)) {
		const folder = byRepo.get(hint.repo);
		if (!folder) {
			continue;
		}
		const full = path.join(folder.uri.fsPath, hint.relativePath);
		try {
			if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
				continue;
			}
			const raw = fs.readFileSync(full, 'utf8');
			const lines = raw.split(/\r?\n/).slice(0, 80).join('\n');
			snippets.push({
				repo: hint.repo,
				relativePath: hint.relativePath,
				snippet: lines.slice(0, 3500),
			});
		} catch {
			// skip unreadable
		}
	}

	return snippets;
}

export function formatTicketCommits(hits: TicketCommitHit[]): string {
	if (!hits.length) {
		return 'No commits found mentioning the ticket key.';
	}
	return hits
		.map((h) => {
			const commits =
				h.commits.length > 0
					? h.commits.map((c) => `- ${c}`).join('\n')
					: '- (none)';
			const files =
				h.files.length > 0
					? h.files.map((f) => `- ${f}`).join('\n')
					: '- (none)';
			return `## ${h.repo}\nCommits:\n${commits}\nFiles touched in those commits:\n${files}`;
		})
		.join('\n\n');
}

export function formatFileSnippets(snippets: FileSnippet[]): string {
	if (!snippets.length) {
		return 'No file snippets collected.';
	}
	return snippets
		.map(
			(s) =>
				`## ${s.repo}: ${s.relativePath}\n\`\`\`\n${s.snippet}\n\`\`\``
		)
		.join('\n\n');
}

export function ticketLooksDone(ticket: TicketContext): boolean {
	const status = (ticket.status ?? '').toLowerCase();
	return (
		status.includes('done') ||
		status.includes('complete') ||
		status.includes('closed') ||
		status.includes('resolved')
	);
}
