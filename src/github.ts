import { execFile } from 'child_process';
import { promisify } from 'util';
import type { GithubChangeSummary, RepoChangeSummary } from './types';

const execFileAsync = promisify(execFile);

async function run(cwd: string, command: string, args: string[]): Promise<string> {
	const { stdout } = await execFileAsync(command, args, {
		cwd,
		maxBuffer: 4 * 1024 * 1024,
		windowsHide: true,
		shell: process.platform === 'win32',
	});
	return stdout.trim();
}

async function summarizeGithubForRepo(
	repo: RepoChangeSummary
): Promise<GithubChangeSummary> {
	try {
		await run(repo.rootPath, 'gh', ['auth', 'status']);
	} catch (error) {
		return {
			label: repo.label,
			available: false,
			summary: '',
			error: `GitHub CLI unavailable or not authenticated (${String(error)})`,
		};
	}

	try {
		let prView = '';
		try {
			prView = await run(repo.rootPath, 'gh', [
				'pr',
				'view',
				'--json',
				'title,url,body,commits,files,baseRefName,headRefName,additions,deletions,state',
			]);
		} catch {
			prView = '';
		}

		if (prView) {
			const parsed = JSON.parse(prView) as {
				title?: string;
				url?: string;
				body?: string;
				baseRefName?: string;
				headRefName?: string;
				additions?: number;
				deletions?: number;
				state?: string;
				files?: Array<{ path: string }>;
				commits?: Array<{ messageHeadline?: string }>;
			};
			const files = (parsed.files ?? []).map((f) => f.path).slice(0, 40);
			const commits = (parsed.commits ?? [])
				.map((c) => c.messageHeadline)
				.filter(Boolean)
				.slice(0, 15);
			return {
				label: repo.label,
				available: true,
				prUrl: parsed.url,
				prTitle: parsed.title,
				summary: [
					`PR: ${parsed.title ?? '(untitled)'} (${parsed.state ?? 'unknown'})`,
					`URL: ${parsed.url ?? ''}`,
					`Branch: ${parsed.headRefName ?? repo.branch} -> ${parsed.baseRefName ?? repo.baseBranch}`,
					`Diffstat: +${parsed.additions ?? 0} / -${parsed.deletions ?? 0}`,
					`Files:\n${files.map((f) => `- ${f}`).join('\n') || '- (none)'}`,
					`Commits:\n${commits.map((c) => `- ${c}`).join('\n') || '- (none)'}`,
					`Body:\n${(parsed.body ?? '').slice(0, 1500)}`,
				].join('\n'),
			};
		}

		// Fallback: compare current branch to base via gh api if remote exists
		const remoteUrl = await run(repo.rootPath, 'git', [
			'config',
			'--get',
			'remote.origin.url',
		]).catch(() => '');
		if (!remoteUrl) {
			return {
				label: repo.label,
				available: false,
				summary: '',
				error: 'No origin remote; skipped GitHub compare.',
			};
		}

		return {
			label: repo.label,
			available: true,
			summary: `No open PR for branch ${repo.branch}. Local compare vs ${repo.baseBranch} should be trusted instead.`,
		};
	} catch (error) {
		return {
			label: repo.label,
			available: false,
			summary: '',
			error: String(error),
		};
	}
}

export async function collectGithubChanges(
	repos: RepoChangeSummary[],
	enabled: boolean
): Promise<GithubChangeSummary[]> {
	if (!enabled || repos.length === 0) {
		return [];
	}

	const results: GithubChangeSummary[] = [];
	for (const repo of repos) {
		if (repo.error) {
			continue;
		}
		results.push(await summarizeGithubForRepo(repo));
	}
	return results;
}

export function formatGithubEvidence(github: GithubChangeSummary[]): string {
	if (github.length === 0) {
		return 'GitHub scan skipped or unavailable.';
	}
	return github
		.map((item) => {
			if (!item.available) {
				return `## ${item.label}\nUnavailable: ${item.error ?? 'unknown'}`;
			}
			return `## ${item.label}\n${item.summary}`;
		})
		.join('\n\n');
}
