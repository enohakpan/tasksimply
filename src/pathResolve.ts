import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { getSearchRoots } from './gitLocal';
import { extractSearchTerms } from './repoSearch';
import type {
	EvidenceBundle,
	RepoChangeSummary,
	SymbolHit,
	TicketContext,
} from './types';

const execFileAsync = promisify(execFile);

export interface VerifiedPath {
	repo: string;
	relativePath: string;
	reason: string;
	score: number;
}

const PRODUCT_REPOS: Array<{ needle: RegExp; repos: string[] }> = [
	{ needle: /\bpearl\b/i, repos: ['pearl', 'oyster', 'opal'] },
	{ needle: /\boyster\b/i, repos: ['oyster'] },
	{ needle: /\bopal\b/i, repos: ['opal', 'oyster'] },
	{ needle: /\boracle\b/i, repos: ['oracle-backend', 'oracle-frontend', 'oracle'] },
	{ needle: /\bncot\b|\bnclt\b|\bnoi\b/i, repos: ['oyster', 'pearl', 'opal'] },
	{ needle: /\bzilla\b/i, repos: ['oyster', 'pearl'] },
];

export function preferredReposFromTicket(ticket: TicketContext): string[] {
	const text = `${ticket.summary}\n${ticket.description}`;
	const preferred = new Set<string>();
	for (const rule of PRODUCT_REPOS) {
		if (rule.needle.test(text)) {
			for (const repo of rule.repos) {
				preferred.add(repo.toLowerCase());
			}
		}
	}
	return [...preferred];
}

function normalizeRel(p: string): string {
	return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

function fileExists(repo: string, relativePath: string): boolean {
	const root = getSearchRoots().find(
		(r) => r.label.toLowerCase() === repo.toLowerCase()
	);
	if (!root) {
		return false;
	}
	return fs.existsSync(path.join(root.rootPath, relativePath));
}

async function recentFilesForRepo(
	rootPath: string,
	strongKeywords: string[],
	phrases: string[]
): Promise<string[]> {
	try {
		const { stdout } = await execFileAsync(
			'git',
			[
				'log',
				'--all',
				'--since=120.days',
				'--name-only',
				'--pretty=format:',
				'--diff-filter=ACMR',
				'-n',
				'200',
			],
			{
				cwd: rootPath,
				maxBuffer: 4 * 1024 * 1024,
				windowsHide: true,
				timeout: 10000,
			}
		);
		const keys = strongKeywords
			.map((k) => k.toLowerCase())
			.filter((k) => k.length >= 4);
		const phraseCompact = phrases.map((p) =>
			p.toLowerCase().replace(/[^a-z0-9]+/g, '')
		);
		return [
			...new Set(
				stdout
					.split(/\r?\n/)
					.map((l) => normalizeRel(l.trim()))
					.filter(Boolean)
					.filter((f) => {
						const lower = f.toLowerCase();
						const compact = lower.replace(/[^a-z0-9]+/g, '');
						// Unrelated Tasks roster seed — never from weak "team"/"card" hits
						if (/seed-tasks-team-roster/i.test(lower)) {
							return false;
						}
						if (/ncotassignment|marknewclientlaunch|forceNcot/i.test(lower)) {
							return true;
						}
						if (phraseCompact.some((p) => p.length >= 8 && compact.includes(p))) {
							return true;
						}
						const hits = keys.filter((k) => lower.includes(k));
						// Require 2+ keyword hits, or one distinctive (>=8) hit
						return hits.length >= 2 || hits.some((k) => k.length >= 8);
					})
			),
		].slice(0, 40);
	} catch {
		return [];
	}
}

export async function collectRecentTouchedFiles(
	ticket: TicketContext
): Promise<VerifiedPath[]> {
	const { strongKeywords, phrases } = extractSearchTerms(ticket);
	const preferred = new Set(preferredReposFromTicket(ticket));
	const roots = getSearchRoots();
	const out: VerifiedPath[] = [];

	for (const root of roots) {
		const files = await recentFilesForRepo(
			root.rootPath,
			strongKeywords,
			phrases
		);
		const repoBoost =
			preferred.size === 0 || preferred.has(root.label.toLowerCase()) ? 30 : 5;
		for (const relativePath of files) {
			out.push({
				repo: root.label,
				relativePath,
				reason: 'recent-git-touch',
				score: repoBoost,
			});
		}
	}
	return out;
}

function companionScore(rel: string, term: string): number {
	let score = 30;
	if (/tickets\/controller\.ts$/i.test(rel)) {
		// Strong only for NCOT assignment terms — otherwise it steals other tickets
		score += /assignNcot|selectFlowOption|forceNcot|shouldForceNcot/i.test(term)
			? 55
			: 5;
	} else if (/flow\/controller\.ts$/i.test(rel)) {
		score += 45;
	} else if (/ncotAssignment\.ts$/i.test(rel)) {
		score += 25;
	} else if (/new-sc.*\/Card\.jsx$/i.test(rel) || /\/Card\.jsx$/i.test(rel)) {
		score += 50;
	} else if (/NewScCardInfoContainer/i.test(rel)) {
		score += 40;
	} else if (/(?:^|\/)new-sc-service\.js$/i.test(rel)) {
		score += 42;
	} else if (/getOracleTicketTagCounts|api\/controller\.ts|api\/routes\.ts/i.test(rel)) {
		score += 48;
	} else if (/generate-copilot-weekly-report|copilot-weekly-report/i.test(rel)) {
		score += 46;
	} else if (/reporting-hd-service|format-duration|timeLog\.ts/i.test(rel)) {
		score += 50;
	} else if (/BotMessage|UserMessage|TicketFullPreview|stripHtml/i.test(rel)) {
		score += 48;
	} else if (/Modal|Slice|flowType/i.test(rel)) {
		score += 22;
	} else if (/reporting-new-sc/i.test(rel)) {
		score -= 40;
	} else if (/seed-tasks-team-roster|reportCancellationEmailsCsv/i.test(rel)) {
		score -= 80;
	} else if (/scripts?\//i.test(rel) || /seed/i.test(rel)) {
		score += 8;
	}
	if (/\.test\.|\.spec\.|__tests__/i.test(rel)) {
		score -= 25;
	}
	if (/onboardingDayCount|daysInOnboarding/i.test(term) && /Card\.jsx|new-sc-service/i.test(rel)) {
		score += 15;
	}
	return score;
}

async function rgCompanionFiles(
	rootPath: string,
	term: string
): Promise<string[]> {
	try {
		const { stdout } = await execFileAsync(
			'rg',
			[
				'--files-with-matches',
				'-i',
				'-F',
				term,
				...['!node_modules', '!.git', '!dist', '!out', '!build'].flatMap((g) => [
					'--glob',
					g,
				]),
				'--glob',
				'*.{ts,tsx,js,jsx,mjs,cjs,json}',
				'.',
			],
			{
				cwd: rootPath,
				maxBuffer: 2 * 1024 * 1024,
				windowsHide: true,
				shell: process.platform === 'win32',
				timeout: 8000,
			}
		);
		return stdout
			.split(/\r?\n/)
			.map((l) => normalizeRel(l.trim()))
			.filter(Boolean);
	} catch {
		return [];
	}
}

async function rgCompanionGlobs(
	rootPath: string,
	globs: string[]
): Promise<string[]> {
	const found: string[] = [];
	for (const g of globs) {
		try {
			const { stdout } = await execFileAsync(
				'rg',
				['--files', '--glob', g, '.'],
				{
					cwd: rootPath,
					maxBuffer: 2 * 1024 * 1024,
					windowsHide: true,
					shell: process.platform === 'win32',
					timeout: 8000,
				}
			);
			for (const line of stdout.split(/\r?\n/)) {
				const rel = normalizeRel(line.trim());
				if (rel) {
					found.push(rel);
				}
			}
		} catch {
			// no matches
		}
	}
	return found;
}

/** Cross-repo companions the main keyword search often under-ranks. */
export async function collectCompanionPaths(
	ticket: TicketContext
): Promise<VerifiedPath[]> {
	const text = `${ticket.summary}\n${ticket.description}`;
	const needsFlowNcot =
		/\b(ncot|nclt|noi)\b/i.test(text) ||
		/new client launch/i.test(text) ||
		/force\s*ncot/i.test(text);
	const needsOracleDayCount =
		/onboarding\s+day\s+count/i.test(text) ||
		(/day\s+count/i.test(text) && /new\s*sc|oracle/i.test(text));
	const needsCopilotWeekly =
		/copilot weekly|requiredTags|optionalTags|subtag/i.test(text) &&
		!needsFlowNcot;
	const needsTimeLogged =
		/time logged|ticket time field|timeLogged/i.test(text) &&
		!needsOracleDayCount;
	const needsHtmlSanitize =
		/raw html|unrendered|plain text|sanitize/i.test(text) && !needsFlowNcot;

	if (
		!needsFlowNcot &&
		!needsOracleDayCount &&
		!needsCopilotWeekly &&
		!needsTimeLogged &&
		!needsHtmlSanitize
	) {
		return [];
	}

	const preferred = new Set(preferredReposFromTicket(ticket));
	const roots = getSearchRoots().filter(
		(r) => preferred.size === 0 || preferred.has(r.label.toLowerCase())
	);

	const terms: string[] = [];
	const globs: string[] = [];
	if (needsFlowNcot) {
		terms.push(
			'assignNcot',
			'selectFlowOption',
			'buildNcotAssignmentUpdate',
			'forceNcot',
			'CreateFlowOptionModal',
			'UpdateFlowOptionModal',
			'updateFlowOptionSlice',
			'markNewClientLaunchNcot',
			'seed:ncot-new-client-launch',
			'shouldForceNcot'
		);
	}
	if (needsOracleDayCount) {
		terms.push(
			'onboardingDayCount',
			'daysInOnboarding',
			'NewScCardInfoContainer',
			'isPaused',
			'isActive'
		);
		globs.push(
			'**/new-sc*/**/Card.jsx',
			'**/NewScCardInfoContainer.jsx',
			'**/new-sc-service.js'
		);
	}
	if (needsCopilotWeekly) {
		terms.push(
			'requiredTags',
			'optionalTags',
			'getOracleTicketTagCounts'
		);
		globs.push(
			'**/generate-copilot-weekly-report.job.js',
			'**/copilot-weekly-report-email.js',
			'**/api/controller.ts',
			'**/api/routes.ts'
		);
	}
	if (needsTimeLogged) {
		terms.push('timeLogged', 'buildTimeLoggedSummary', 'timeLoggedMinutes');
		globs.push(
			'**/reporting-hd-service.js',
			'**/format-duration.js',
			'**/timeLog.ts'
		);
	}
	if (needsHtmlSanitize) {
		terms.push('stripHtml', 'dangerouslySetInnerHTML');
		globs.push(
			'**/BotMessage.tsx',
			'**/UserMessage.tsx',
			'**/TicketFullPreview.tsx'
		);
	}

	const out: VerifiedPath[] = [];
	const seen = new Set<string>();

	const push = (repo: string, rel: string, reason: string, score: number) => {
		const key = `${repo.toLowerCase()}::${rel}`;
		if (seen.has(key) || !rel) {
			return;
		}
		seen.add(key);
		out.push({ repo, relativePath: rel, reason, score });
	};

	for (const root of roots) {
		for (const term of terms) {
			const files = await rgCompanionFiles(root.rootPath, term);
			for (const rel of files) {
				if (/seed-tasks-team-roster|reportCancellationEmailsCsv/i.test(rel)) {
					continue;
				}
				// Don't let oyster tickets/controller steal HTML / time / weekly-report tickets
				if (
					/tickets\/controller\.ts$/i.test(rel) &&
					(needsHtmlSanitize || needsTimeLogged || needsCopilotWeekly) &&
					!needsFlowNcot
				) {
					continue;
				}
				push(root.label, rel, `companion:${term}`, companionScore(rel, term));
			}
		}
		if (globs.length > 0) {
			const found = await rgCompanionGlobs(root.rootPath, globs);
			for (const rel of found) {
				if (/reporting-new-sc|seed-tasks-team-roster/i.test(rel)) {
					continue;
				}
				push(
					root.label,
					rel,
					'companion:path-glob',
					companionScore(rel, 'glob')
				);
			}
		}
	}

	return out.sort((a, b) => b.score - a.score).slice(0, 40);
}

export function buildVerifiedPaths(
	ticket: TicketContext,
	evidence: EvidenceBundle,
	recentTouched: VerifiedPath[] = [],
	companions: VerifiedPath[] = []
): VerifiedPath[] {
	const preferred = new Set(preferredReposFromTicket(ticket));
	const ticketText = `${ticket.summary}\n${ticket.description}`;
	const oracleDayCount =
		/onboarding\s+day\s+count/i.test(ticketText) ||
		(/day\s+count/i.test(ticketText) && /new\s*sc|oracle/i.test(ticketText));
	const isNcot =
		/\b(ncot|nclt|noi)\b/i.test(ticketText) ||
		/new client launch/i.test(ticketText) ||
		/force\s*ncot/i.test(ticketText);
	const isCopilotWeekly =
		/copilot weekly|requiredTags|optionalTags|subtag/i.test(ticketText) &&
		!isNcot;
	const isTimeLogged =
		/time logged|ticket time field|timeLogged/i.test(ticketText) &&
		!oracleDayCount;
	const isHtmlSanitize =
		/raw html|unrendered|plain text/i.test(ticketText) && !isNcot;
	const map = new Map<string, VerifiedPath>();

	const bump = (
		repo: string,
		relativePath: string,
		reason: string,
		score: number
	) => {
		const rel = normalizeRel(relativePath);
		if (!repo || !rel || !fileExists(repo, rel)) {
			return;
		}
		let s = score;
		if (preferred.size > 0) {
			if (preferred.has(repo.toLowerCase())) {
				s += 25;
			} else if (/oracle/i.test(repo) && !preferred.has(repo.toLowerCase())) {
				s -= 40;
			}
		}
		if (/tickets\/controller\.ts$/i.test(rel)) {
			s += isNcot ? 35 : -25;
		} else if (/flow\/controller\.ts$/i.test(rel)) {
			s += isNcot ? 28 : 0;
		} else if (/ncotAssignment\.ts$/i.test(rel)) {
			s += isNcot ? 14 : -40;
		} else if (/FlowOption|flowType|updateFlowOptionSlice/i.test(rel)) {
			s += isNcot ? 16 : 0;
		} else if (/\/scripts?\//i.test(rel) || /seed/i.test(rel)) {
			s += 6;
		}
		if (oracleDayCount) {
			if (/new-sc.*\/Card\.jsx$/i.test(rel) || /NewScCardInfoContainer/i.test(rel)) {
				s += 45;
			} else if (/(?:^|\/)new-sc-service\.js$/i.test(rel)) {
				s += 35;
			} else if (/reporting-new-sc-service/i.test(rel)) {
				s -= 70;
			} else if (/seed-tasks-team-roster/i.test(rel)) {
				s -= 100;
			} else if (/NewScCardsListPage/i.test(rel)) {
				s -= 15;
			}
		}
		if (isCopilotWeekly) {
			if (/getOracleTicketTagCounts|api\/(controller|routes)\.ts/i.test(rel)) {
				s += 40;
			}
			if (/generate-copilot-weekly-report|copilot-weekly-report/i.test(rel)) {
				s += 38;
			}
			if (/reportCancellationEmailsCsv/i.test(rel)) {
				s -= 80;
			}
		}
		if (isTimeLogged) {
			if (/reporting-hd-service|format-duration|timeLog\.ts/i.test(rel)) {
				s += 45;
			}
			if (/reporting-validation|reporting-new-sc/i.test(rel)) {
				s -= 50;
			}
		}
		if (isHtmlSanitize) {
			if (/BotMessage|UserMessage|TicketFullPreview|selectedTicket/i.test(rel)) {
				s += 50;
			}
			if (/tickets\/controller\.ts$/i.test(rel)) {
				s -= 40;
			}
		}
		if (/\.test\.|\.spec\.|__tests__/i.test(rel)) {
			s -= 35;
		}
		const key = `${repo.toLowerCase()}::${rel}`;
		const existing = map.get(key);
		if (existing) {
			existing.score += s;
			if (!existing.reason.includes(reason)) {
				existing.reason += `, ${reason}`;
			}
			return;
		}
		map.set(key, { repo, relativePath: rel, reason, score: s });
	};

	for (const item of recentTouched) {
		bump(item.repo, item.relativePath, item.reason, item.score);
	}

	for (const item of companions) {
		bump(item.repo, item.relativePath, item.reason, item.score);
	}

	for (const hit of evidence.symbolHits ?? []) {
		const base =
			hit.kind === 'definition' ? 58 : hit.kind === 'call' ? 22 : 40;
		bump(
			hit.repo,
			hit.relativePath,
			`symbol:${hit.symbol}${hit.kind ? `:${hit.kind}` : ''}`,
			base
		);
	}

	for (const local of evidence.local ?? []) {
		for (const f of local.changedFiles ?? []) {
			bump(local.label, f, 'local-change', 50);
		}
	}

	for (const commit of evidence.ticketCommits ?? []) {
		for (const f of commit.files ?? []) {
			bump(commit.repo, f, 'ticket-commit', 45);
		}
	}

	for (const hint of evidence.repoHints ?? []) {
		bump(hint.repo, hint.relativePath, 'search-hint', Math.min(hint.score, 20));
	}

	return [...map.values()].sort((a, b) => b.score - a.score).slice(0, 80);
}

function pathRoleHint(relativePath: string): string {
	if (/tickets\/controller\.ts$/i.test(relativePath)) {
		return 'ROLE=runtime-assign (assignNcot / selectFlowOption)';
	}
	if (/flow\/controller\.ts$/i.test(relativePath)) {
		return 'ROLE=persist-forceNcot';
	}
	if (/ncotAssignment\.ts$/i.test(relativePath)) {
		return 'ROLE=helper (not create/menu Where)';
	}
	if (/markNewClientLaunchNcot/i.test(relativePath)) {
		return 'ROLE=ops-mongo-update';
	}
	if (/CreateFlowOptionModal|UpdateFlowOptionModal/i.test(relativePath)) {
		return 'ROLE=pearl-forceNcot-ui';
	}
	if (/updateFlowOptionSlice|flowType/i.test(relativePath)) {
		return 'ROLE=pearl-forceNcot-wiring';
	}
	if (/new-sc.*\/Card\.jsx$/i.test(relativePath) || /\/Card\.jsx$/i.test(relativePath)) {
		return 'ROLE=oracle-card-ui (day-count display target)';
	}
	if (/NewScCardInfoContainer/i.test(relativePath)) {
		return 'ROLE=oracle-card-ui-support';
	}
	if (/(?:^|\/)new-sc-service\.js$/i.test(relativePath)) {
		return 'ROLE=oracle-pipeline-state (isActive/isPaused)';
	}
	if (/reporting-new-sc-service/i.test(relativePath)) {
		return 'ROLE=reject-for-day-count (weekly reporting)';
	}
	if (/seed-tasks-team-roster/i.test(relativePath)) {
		return 'ROLE=reject (tasks roster seed)';
	}
	if (/\.test\.|\.spec\./i.test(relativePath)) {
		return 'ROLE=test-only';
	}
	return '';
}

export function formatVerifiedPaths(paths: VerifiedPath[]): string {
	if (paths.length === 0) {
		return 'No verified on-disk paths found.';
	}
	return paths
		.map((p, i) => {
			const role = pathRoleHint(p.relativePath);
			const rolePart = role ? `  ${role}` : '';
			return `${i + 1}. ${p.repo}: ${p.relativePath}  [${p.reason}] score=${p.score}${rolePart}`;
		})
		.join('\n');
}

export function filterEvidenceByPreference(
	ticket: TicketContext,
	evidence: EvidenceBundle
): EvidenceBundle {
	const preferred = preferredReposFromTicket(ticket);
	if (preferred.length === 0) {
		return evidence;
	}

	const prefer = (repo: string) => preferred.includes(repo.toLowerCase());
	const kindRank = (k?: SymbolHit['kind']) =>
		k === 'definition' ? 2 : k === 'other' ? 1 : 0;

	return {
		...evidence,
		symbolHits: [...(evidence.symbolHits ?? [])].sort((a, b) => {
			const ap = prefer(a.repo) ? 1 : 0;
			const bp = prefer(b.repo) ? 1 : 0;
			if (ap !== bp) {
				return bp - ap;
			}
			const kd = kindRank(b.kind) - kindRank(a.kind);
			if (kd !== 0) {
				return kd;
			}
			return 0;
		}),
		repoHints: [...(evidence.repoHints ?? [])].sort((a, b) => {
			const ap = prefer(a.repo) ? 1 : 0;
			const bp = prefer(b.repo) ? 1 : 0;
			if (ap !== bp) {
				return bp - ap;
			}
			return b.score - a.score;
		}),
		fileSnippets: [...(evidence.fileSnippets ?? [])].sort((a, b) => {
			return Number(prefer(b.repo)) - Number(prefer(a.repo));
		}),
	};
}

/** Force Where onto a real on-disk path; fix hallucinated repo names. */
export function repairWherePath(
	where: string,
	verified: VerifiedPath[]
): string {
	const raw = (where || '').trim();
	if (!raw || raw === 'none found' || verified.length === 0) {
		return verified[0] ? `${verified[0].repo}: ${verified[0].relativePath}` : raw || 'none found';
	}

	const cleaned = raw.replace(/^\.?\//, '');
	const m = cleaned.match(/^([A-Za-z0-9._-]+)\s*:\s*(.+)$/);
	const repoFromWhere = m?.[1];
	const pathFromWhere = normalizeRel(m?.[2] ?? cleaned);

	// Exact match
	const exact = verified.find(
		(v) =>
			v.relativePath === pathFromWhere &&
			(!repoFromWhere || v.repo.toLowerCase() === repoFromWhere.toLowerCase())
	);
	if (exact) {
		return `${exact.repo}: ${exact.relativePath}`;
	}

	// Same relative path, different (hallucinated) repo
	const byPath = verified.find((v) => v.relativePath === pathFromWhere);
	if (byPath) {
		return `${byPath.repo}: ${byPath.relativePath}`;
	}

	// Same basename
	const base = path.posix.basename(pathFromWhere);
	const byBase = verified.find(
		(v) => path.posix.basename(v.relativePath) === base
	);
	if (byBase) {
		return `${byBase.repo}: ${byBase.relativePath}`;
	}

	// Suffix match
	const bySuffix = verified.find(
		(v) =>
			v.relativePath.endsWith(pathFromWhere) ||
			pathFromWhere.endsWith(v.relativePath)
	);
	if (bySuffix) {
		return `${bySuffix.repo}: ${bySuffix.relativePath}`;
	}

	return `${verified[0].repo}: ${verified[0].relativePath}`;
}

export function summarizeLocalChangedFiles(local: RepoChangeSummary[]): string {
	const lines: string[] = [];
	for (const repo of local) {
		if (!repo.changedFiles?.length) {
			continue;
		}
		lines.push(`## ${repo.label}`);
		for (const f of repo.changedFiles.slice(0, 40)) {
			lines.push(`- ${repo.label}: ${normalizeRel(f)}`);
		}
	}
	return lines.length > 0 ? lines.join('\n') : 'No current local changed files.';
}
