import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as vscode from 'vscode';
import type { TicketContext } from './types';

const execFileAsync = promisify(execFile);

const STOP = new Set([
	'a', 'an', 'the', 'and', 'or', 'to', 'of', 'in', 'on', 'for', 'with', 'from',
	'into', 'over', 'under', 'by', 'as', 'is', 'are', 'be', 'this', 'that', 'it',
	'we', 'you', 'they', 'our', 'your', 'should', 'will', 'can', 'need', 'needs',
	'add', 'make', 'use', 'using', 'used', 'via', 'when', 'where', 'what', 'how',
	'please', 'ticket', 'task', 'issue', 'story', 'bug', 'fix', 'update', 'new',
	'display', 'show', 'create', 'implement', 'handle', 'test', 'ensure', 'support',
]);

const CODE_GLOBS = [
	'**/*.{ts,tsx,js,jsx,mjs,cjs,vue,svelte}',
	'**/*.{java,kt,kts,cs,go,py,rb,php,swift}',
	'**/*.{json,yml,yaml,md,graphql,sql}',
];

export interface RepoFileHint {
	repo: string;
	relativePath: string;
	score: number;
	matchedOn: string;
}

function extractKeywords(ticket: TicketContext): string[] {
	const raw = `${ticket.summary}\n${ticket.description}`;
	const tokens = raw
		.toLowerCase()
		.replace(/https?:\/\/\S+/g, ' ')
		.replace(/[^a-z0-9_/\-.]+/g, ' ')
		.split(/\s+/)
		.map((t) => t.trim())
		.filter((t) => t.length >= 3 && !STOP.has(t) && !/^\d+$/.test(t));

	// Prefer distinctive multi-part tokens and camel/pascal-ish words
	const scored = new Map<string, number>();
	for (const token of tokens) {
		const weight =
			(token.includes('-') || token.includes('_') || /[A-Z]/.test(token) ? 3 : 1) +
			Math.min(token.length / 8, 2);
		scored.set(token, (scored.get(token) ?? 0) + weight);
	}

	return [...scored.entries()]
		.sort((a, b) => b[1] - a[1])
		.map(([token]) => token)
		.slice(0, 12);
}

async function pathMatches(
	folder: vscode.WorkspaceFolder,
	keyword: string,
	limit: number
): Promise<vscode.Uri[]> {
	const pattern = new vscode.RelativePattern(folder, `**/*${keyword}*`);
	return vscode.workspace.findFiles(
		pattern,
		'{**/node_modules/**,**/.git/**,**/dist/**,**/out/**,**/build/**,**/.next/**,**/coverage/**}',
		limit
	);
}

async function contentMatches(
	rootPath: string,
	keyword: string,
	limit: number
): Promise<string[]> {
	try {
		const { stdout } = await execFileAsync(
			'rg',
			[
				'-l',
				'-i',
				'--max-count',
				'1',
				'--glob',
				'!node_modules',
				'--glob',
				'!.git',
				'--glob',
				'!dist',
				'--glob',
				'!out',
				'--glob',
				'!build',
				'--glob',
				'!*.lock',
				keyword,
				'.',
			],
			{
				cwd: rootPath,
				maxBuffer: 2 * 1024 * 1024,
				windowsHide: true,
				shell: process.platform === 'win32',
			}
		);
		return stdout
			.split(/\r?\n/)
			.map((line) => line.trim().replace(/^\.\//, ''))
			.filter(Boolean)
			.slice(0, limit);
	} catch {
		return [];
	}
}

async function sampleCodeFiles(
	folder: vscode.WorkspaceFolder,
	limit: number
): Promise<vscode.Uri[]> {
	const found: vscode.Uri[] = [];
	for (const glob of CODE_GLOBS) {
		const uris = await vscode.workspace.findFiles(
			new vscode.RelativePattern(folder, glob),
			'{**/node_modules/**,**/.git/**,**/dist/**,**/out/**,**/build/**,**/.next/**,**/coverage/**}',
			Math.ceil(limit / CODE_GLOBS.length)
		);
		found.push(...uris);
		if (found.length >= limit) {
			break;
		}
	}
	return found.slice(0, limit);
}

export async function searchRepoHints(ticket: TicketContext): Promise<RepoFileHint[]> {
	const folders = vscode.workspace.workspaceFolders ?? [];
	if (folders.length === 0) {
		return [];
	}

	const keywords = extractKeywords(ticket);
	const scores = new Map<string, RepoFileHint>();

	const bump = (
		repo: string,
		relativePath: string,
		points: number,
		matchedOn: string
	) => {
		const key = `${repo}::${relativePath.replace(/\\/g, '/')}`;
		const existing = scores.get(key);
		if (existing) {
			existing.score += points;
			if (!existing.matchedOn.includes(matchedOn)) {
				existing.matchedOn = `${existing.matchedOn}, ${matchedOn}`;
			}
			return;
		}
		scores.set(key, {
			repo,
			relativePath: relativePath.replace(/\\/g, '/'),
			score: points,
			matchedOn,
		});
	};

	for (const folder of folders) {
		const repo = path.basename(folder.uri.fsPath);

		for (const keyword of keywords) {
			const byPath = await pathMatches(folder, keyword, 25);
			for (const uri of byPath) {
				const rel = path.relative(folder.uri.fsPath, uri.fsPath);
				bump(repo, rel, 8, `path:${keyword}`);
			}

			const byContent = await contentMatches(folder.uri.fsPath, keyword, 20);
			for (const rel of byContent) {
				bump(repo, rel, 5, `content:${keyword}`);
			}
		}

		// Always include a small sample so the model has orientation even with weak keywords
		const sample = await sampleCodeFiles(folder, 30);
		for (const uri of sample) {
			const rel = path.relative(folder.uri.fsPath, uri.fsPath);
			bump(repo, rel, 1, 'sample');
		}
	}

	return [...scores.values()]
		.sort((a, b) => b.score - a.score)
		.slice(0, 60);
}

export function formatRepoHints(hints: RepoFileHint[]): string {
	if (hints.length === 0) {
		return 'No workspace files discovered for hints.';
	}
	return hints
		.map(
			(h, i) =>
				`${i + 1}. ${h.repo}: ${h.relativePath} (score=${h.score}, matched=${h.matchedOn})`
		)
		.join('\n');
}
