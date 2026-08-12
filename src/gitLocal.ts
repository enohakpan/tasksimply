import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { RepoChangeSummary } from './types';

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<string> {
	const { stdout } = await execFileAsync('git', args, {
		cwd,
		maxBuffer: 8 * 1024 * 1024,
		windowsHide: true,
	});
	return stdout.trim();
}

function folderLabel(folderPath: string): string {
	return path.basename(folderPath);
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

async function resolveBaseBranch(cwd: string, preferred: string): Promise<string> {
	const candidates = [preferred, 'main', 'master', 'develop'];
	const unique = [...new Set(candidates.filter(Boolean))];

	for (const branch of unique) {
		try {
			await runGit(cwd, ['rev-parse', '--verify', `refs/heads/${branch}`]);
			return branch;
		} catch {
			// try remotes next
		}
		try {
			await runGit(cwd, ['rev-parse', '--verify', `refs/remotes/origin/${branch}`]);
			return `origin/${branch}`;
		} catch {
			// continue
		}
	}

	try {
		const symbolic = await runGit(cwd, ['symbolic-ref', 'refs/remotes/origin/HEAD']);
		const match = symbolic.match(/refs\/remotes\/origin\/(.+)$/);
		if (match?.[1]) {
			return `origin/${match[1]}`;
		}
	} catch {
		// ignore
	}

	return preferred || 'main';
}

function truncate(text: string, maxChars: number): string {
	if (text.length <= maxChars) {
		return text;
	}
	return `${text.slice(0, maxChars)}\n\n...[truncated ${text.length - maxChars} chars]`;
}

async function summarizeRepo(
	rootPath: string,
	preferredBase: string
): Promise<RepoChangeSummary> {
	const label = folderLabel(rootPath);

	try {
		const branch = await runGit(rootPath, ['rev-parse', '--abbrev-ref', 'HEAD']);
		const baseBranch = await resolveBaseBranch(rootPath, preferredBase);
		const status = await runGit(rootPath, ['status', '--short', '--branch']);

		let changedFiles: string[] = [];
		let diffSummary = '';
		let commits: string[] = [];

		try {
			const nameOnly = await runGit(rootPath, [
				'diff',
				'--name-only',
				`${baseBranch}...HEAD`,
			]);
			changedFiles = nameOnly
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter(Boolean);
		} catch {
			changedFiles = [];
		}

		// Also include unstaged/untracked files from status
		const statusFiles = status
			.split(/\r?\n/)
			.slice(1)
			.map((line) => line.trim())
			.filter(Boolean)
			.map((line) => line.replace(/^[MARCDU\?\!\s]{1,3}\s+/, '').trim())
			.filter(Boolean);
		changedFiles = [...new Set([...changedFiles, ...statusFiles])];

		try {
			const patch = await runGit(rootPath, [
				'diff',
				'--stat',
				'--patch',
				'--unified=2',
				`${baseBranch}...HEAD`,
			]);
			const working = await runGit(rootPath, ['diff', '--stat', '--patch', '--unified=2']);
			diffSummary = truncate(
				[`### Commits vs ${baseBranch}`, patch, '### Working tree', working]
					.filter(Boolean)
					.join('\n\n'),
				12000
			);
		} catch (error) {
			diffSummary = `Unable to collect full diff: ${String(error)}`;
		}

		try {
			const log = await runGit(rootPath, [
				'log',
				'--oneline',
				'--no-decorate',
				`${baseBranch}..HEAD`,
			]);
			commits = log
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter(Boolean)
				.slice(0, 20);
		} catch {
			commits = [];
		}

		return {
			label,
			rootPath,
			branch,
			baseBranch,
			status,
			changedFiles,
			diffSummary,
			commits,
		};
	} catch (error) {
		return {
			label,
			rootPath,
			branch: 'unknown',
			baseBranch: preferredBase,
			status: '',
			changedFiles: [],
			diffSummary: '',
			commits: [],
			error: String(error),
		};
	}
}

export async function collectLocalChanges(
	preferredBaseBranch: string
): Promise<RepoChangeSummary[]> {
	const folders = vscode.workspace.workspaceFolders ?? [];
	if (folders.length === 0) {
		return [];
	}

	const roots = new Set<string>();
	for (const folder of folders) {
		const gitRoot = await findGitRoot(folder.uri.fsPath);
		if (gitRoot) {
			roots.add(gitRoot);
		}
	}

	const summaries: RepoChangeSummary[] = [];
	for (const root of roots) {
		summaries.push(await summarizeRepo(root, preferredBaseBranch));
	}
	return summaries;
}

export function formatLocalEvidence(local: RepoChangeSummary[]): string {
	if (local.length === 0) {
		return 'No git repositories found in the workspace.';
	}

	return local
		.map((repo) => {
			if (repo.error) {
				return `## ${repo.label}\nError: ${repo.error}`;
			}
			const files =
				repo.changedFiles.length > 0
					? repo.changedFiles.slice(0, 40).map((f) => `- ${f}`).join('\n')
					: '- (no changed files detected)';
			const commits =
				repo.commits.length > 0
					? repo.commits.map((c) => `- ${c}`).join('\n')
					: '- (no commits ahead of base)';
			return [
				`## ${repo.label}`,
				`Path: ${repo.rootPath}`,
				`Branch: ${repo.branch}`,
				`Base: ${repo.baseBranch}`,
				`Status:\n${repo.status || '(clean)'}`,
				`Changed files:\n${files}`,
				`Commits:\n${commits}`,
				`Diff summary:\n${repo.diffSummary || '(none)'}`,
			].join('\n');
		})
		.join('\n\n');
}
