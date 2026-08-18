import { execFile } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';
import type {
	FileSnippet,
	SymbolHit,
	TicketCommitHit,
	TicketContext,
} from './types';
import { discoverWorkspaceGitRoots, getSearchRoots } from './gitLocal';
import { extractSearchTerms, type RepoFileHint } from './repoSearch';

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<string> {
	const { stdout } = await execFileAsync('git', args, {
		cwd,
		maxBuffer: 4 * 1024 * 1024,
		windowsHide: true,
		timeout: 10000,
	});
	return stdout.trim();
}

export async function collectTicketCommits(
	ticketKey?: string
): Promise<TicketCommitHit[]> {
	if (!ticketKey) {
		return [];
	}

	const roots = discoverWorkspaceGitRoots();
	const hits: TicketCommitHit[] = [];

	for (const root of roots) {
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

function centeredSnippet(
	raw: string,
	anchors: string[],
	radius = 35
): { snippet: string; anchorLine?: number } {
	const lines = raw.split(/\r?\n/);
	let bestIdx = -1;
	const lowerAnchors = anchors.map((a) => a.toLowerCase()).filter(Boolean);

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].toLowerCase();
		if (lowerAnchors.some((a) => line.includes(a))) {
			bestIdx = i;
			break;
		}
	}

	if (bestIdx < 0) {
		// Fallback: first non-import dense block after imports
		bestIdx = Math.min(40, Math.floor(lines.length / 5));
	}

	const start = Math.max(0, bestIdx - radius);
	const end = Math.min(lines.length, bestIdx + radius);
	const slice = lines.slice(start, end);
	const numbered = slice.map((l, i) => `${start + i + 1}: ${l}`).join('\n');
	return {
		snippet: numbered.slice(0, 4500),
		anchorLine: bestIdx + 1,
	};
}

export async function collectFileSnippets(
	hints: RepoFileHint[],
	ticket: TicketContext,
	symbolHits: SymbolHit[] = [],
	limit = 14
): Promise<FileSnippet[]> {
	const searchRoots = getSearchRoots();
	const byRepo = new Map(searchRoots.map((r) => [r.label, r.rootPath]));
	const { phrases, symbols, strongKeywords } = extractSearchTerms(ticket);
	const anchors = [...phrases, ...symbols, ...strongKeywords].slice(0, 30);

	const targets: Array<{ repo: string; relativePath: string; extraAnchors: string[] }> =
		[];
	const seen = new Set<string>();

	const pushTarget = (repo: string, relativePath: string, extra: string[] = []) => {
		const key = `${repo}::${relativePath.replace(/\\/g, '/')}`;
		if (seen.has(key)) {
			return;
		}
		seen.add(key);
		targets.push({
			repo,
			relativePath: relativePath.replace(/\\/g, '/'),
			extraAnchors: extra,
		});
	};

	// Prefer symbol-hit files first
	for (const hit of symbolHits.slice(0, 20)) {
		pushTarget(hit.repo, hit.relativePath, [hit.symbol, hit.lineText]);
	}
	for (const hint of hints.slice(0, 25)) {
		pushTarget(hint.repo, hint.relativePath);
	}

	const snippets: FileSnippet[] = [];
	for (const target of targets.slice(0, limit)) {
		const rootPath = byRepo.get(target.repo);
		if (!rootPath) {
			continue;
		}
		const full = path.join(rootPath, target.relativePath);
		try {
			if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
				continue;
			}
			const raw = fs.readFileSync(full, 'utf8');
			const { snippet, anchorLine } = centeredSnippet(raw, [
				...target.extraAnchors,
				...anchors,
			]);
			snippets.push({
				repo: target.repo,
				relativePath: target.relativePath,
				snippet,
				anchorLine,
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
		.map((s) => {
			const loc = s.anchorLine ? ` (around line ${s.anchorLine})` : '';
			return `## ${s.repo}: ${s.relativePath}${loc}\n\`\`\`\n${s.snippet}\n\`\`\``;
		})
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
