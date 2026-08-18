import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import type { TicketContext, SymbolHit } from './types';
import { getSearchRoots } from './gitLocal';

const execFileAsync = promisify(execFile);

const STOP = new Set([
	'a', 'an', 'the', 'and', 'or', 'to', 'of', 'in', 'on', 'for', 'with', 'from',
	'into', 'over', 'under', 'by', 'as', 'is', 'are', 'be', 'this', 'that', 'it',
	'we', 'you', 'they', 'our', 'your', 'should', 'will', 'can', 'need', 'needs',
	'add', 'make', 'use', 'using', 'used', 'via', 'when', 'where', 'what', 'how',
	'please', 'ticket', 'task', 'issue', 'story', 'bug', 'fix', 'update',
	'display', 'show', 'create', 'implement', 'handle', 'test', 'ensure', 'support',
	'based', 'also', 'than', 'then', 'them', 'these', 'those', 'such', 'same',
	'just', 'only', 'more', 'most', 'some', 'any', 'all', 'each', 'both',
]);

/** Weak tokens that accumulate false positives in changelogs/UI */
const WEAK = new Set([
	'team', 'menu', 'logic', 'option', 'selection', 'client', 'launch', 'office',
	'user', 'data', 'file', 'code', 'work', 'flow', 'process', 'system', 'app',
	'page', 'view', 'component', 'state', 'type', 'field', 'value', 'list',
	'card', 'cards', 'count', 'day', 'days', 'badge', 'indicator', 'tracking',
	'edge', 'cases', 'script', 'seed', 'update', 'display', 'oracle', 'prospective',
]);

/** Never search these as symbols — they match half the monorepo. */
const USELESS_SYMBOLS = new Set([
	'card', 'cards', 'sccards', 'team', 'count', 'day', 'days', 'page', 'list',
	'new', 'sc', 'ui', 'api', 'data', 'file', 'type', 'props', 'state',
]);

function isUsefulSymbol(symbol: string): boolean {
	const s = symbol.trim();
	if (s.length < 4) {
		return false;
	}
	const lower = s.toLowerCase();
	if (USELESS_SYMBOLS.has(lower) || WEAK.has(lower)) {
		return false;
	}
	// Bare ticket-key prefixes (OR, INT) and all-caps noise
	if (/^[A-Z]{2,3}$/.test(s)) {
		return false;
	}
	return true;
}

const NOISE_PATH =
	/(^|\/)(version|changelog|changelogs|release-notes|docs?|readme)(\/|$)/i;
const NOISE_FILE = /(changelog|releasenotes|versioncontainer|migrationguide)/i;

const EXCLUDE_GLOBS = [
	'!node_modules',
	'!.git',
	'!dist',
	'!out',
	'!build',
	'!.next',
	'!coverage',
	'!*.lock',
	'!**/package-lock.json',
	'!**/yarn.lock',
];

export interface RepoFileHint {
	repo: string;
	relativePath: string;
	score: number;
	matchedOn: string;
}

function extractQuotedPhrases(text: string): string[] {
	const phrases: string[] = [];
	const re = /["'“]([^"'”]{4,80})["'”]/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text))) {
		phrases.push(m[1].trim());
	}
	return [...new Set(phrases)];
}

function extractIdentifiers(text: string): string[] {
	const idents = text.match(/\b[A-Z]?[a-z]+(?:[A-Z][a-z0-9]+)+\b/g) ?? [];
	const snake = text.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/gi) ?? [];
	const dotted = text.match(/\b[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+\b/gi) ?? [];
	return [...new Set([...idents, ...snake, ...dotted])].slice(0, 20);
}

function extractDomainTokens(text: string): string[] {
	// Short domain-looking tokens: NCOT, NCLT, OAC, OAR, NOI, HD, etc.
	const caps = text.match(/\b[A-Z]{2,8}\b/g) ?? [];
	const mixed = text.match(/\b(?:is|hd|force)?[A-Z][a-zA-Z0-9]{2,}\b/g) ?? [];
	return [...new Set([...caps, ...mixed.map((t) => t)])].slice(0, 20);
}

export function extractSearchTerms(ticket: TicketContext): {
	phrases: string[];
	symbols: string[];
	keywords: string[];
	strongKeywords: string[];
} {
	const raw = `${ticket.summary}\n${ticket.description}`;
	const phrases = extractQuotedPhrases(raw);

	// Also treat Title Case multi-word runs as phrases (e.g. New Client Launch)
	const titlePhrases =
		raw.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,4}\b/g)?.map((p) => p.trim()) ??
		[];
	for (const p of titlePhrases) {
		if (p.length >= 8 && !phrases.includes(p)) {
			phrases.push(p);
		}
	}

	const symbols = extractIdentifiers(raw);
	const domain = extractDomainTokens(raw);

	const tokens = raw
		.toLowerCase()
		.replace(/https?:\/\/\S+/g, ' ')
		.replace(/[^a-z0-9_/\-.]+/g, ' ')
		.split(/\s+/)
		.map((t) => t.trim())
		.filter((t) => t.length >= 3 && !STOP.has(t) && !/^\d+$/.test(t));

	const scored = new Map<string, number>();
	for (const token of tokens) {
		let weight = 1 + Math.min(token.length / 10, 2);
		if (token.includes('-') || token.includes('_')) {
			weight += 3;
		}
		if (WEAK.has(token)) {
			weight *= 0.35;
		}
		// Domain-ish tokens (ncot, nclt, oyster, pearl)
		if (/^(ncot|nclt|oac|oar|noi|zilla|opal|oyster|pearl|hub)/i.test(token)) {
			weight += 8;
		}
		scored.set(token, (scored.get(token) ?? 0) + weight);
	}

	// Boost phrase words without treating "new" alone as a keyword
	for (const phrase of phrases) {
		const parts = phrase.toLowerCase().split(/\s+/).filter((p) => p.length >= 3);
		for (const part of parts) {
			if (STOP.has(part) && part !== 'new') {
				continue;
			}
			scored.set(part, (scored.get(part) ?? 0) + 2);
		}
	}

	for (const d of domain) {
		const key = d.toLowerCase();
		scored.set(key, (scored.get(key) ?? 0) + 10);
	}

	const keywords = [...scored.entries()]
		.sort((a, b) => b[1] - a[1])
		.map(([token]) => token)
		.slice(0, 14);

	const strongKeywords = [...scored.entries()]
		.filter(([token, score]) => score >= 4 && !WEAK.has(token))
		.sort((a, b) => b[1] - a[1])
		.map(([token]) => token)
		.slice(0, 10);

	// Symbol candidates — identifiers/phrases only; never weak tokens like Cards/Team/Count
	const symbolSet = new Set<string>([
		...symbols.filter(isUsefulSymbol),
		...domain.filter((d) => isUsefulSymbol(d)),
	]);

	const isNcotTicket =
		/\b(ncot|nclt|noi)\b/i.test(raw) ||
		/new client launch/i.test(raw) ||
		/force\s*ncot/i.test(raw);

	// Derived symbols only when the ticket is actually about that domain
	if (isNcotTicket) {
		for (const sym of [
			'assignNcot',
			'forceNcot',
			'shouldForceNcot',
			'isNclt',
			'ncltTickets',
			'buildNcotAssignmentUpdate',
			'selectFlowOption',
			'isNewClientLaunchMessage',
			'markNewClientLaunchNcot',
			'CreateFlowOptionModal',
			'UpdateFlowOptionModal',
			'updateFlowOptionSlice',
			'flowType',
		]) {
			symbolSet.add(sym);
		}
	}

	if (/new client launch/i.test(raw)) {
		phrases.push('New Client Launch');
	}

	if (/onboarding\s+day\s+count/i.test(raw) || (/day\s+count/i.test(raw) && /new\s*sc|oracle/i.test(raw))) {
		phrases.push('onboarding day count');
		phrases.push('New SC');
		for (const sym of [
			'onboardingDayCount',
			'daysInOnboarding',
			'NewScCardInfoContainer',
			'isPaused',
			'isActive',
		]) {
			symbolSet.add(sym);
		}
	}

	if (/copilot weekly|requiredTags|optionalTags|subtag/i.test(raw)) {
		phrases.push('requiredTags');
		phrases.push('optionalTags');
		for (const sym of [
			'requiredTags',
			'optionalTags',
			'getOracleTicketTagCounts',
		]) {
			symbolSet.add(sym);
		}
	}

	if (/time logged|ticket time field|timeLogged/i.test(raw)) {
		phrases.push('Time Logged');
		for (const sym of [
			'timeLogged',
			'buildTimeLoggedSummary',
			'timeLoggedMinutes',
		]) {
			symbolSet.add(sym);
		}
	}

	if (/raw html|unrendered html|plain text/i.test(raw)) {
		phrases.push('raw HTML');
		for (const sym of ['stripHtml', 'dangerouslySetInnerHTML']) {
			symbolSet.add(sym);
		}
	}

	return {
		phrases: phrases.slice(0, 8),
		symbols: [...symbolSet].filter(isUsefulSymbol).slice(0, 24),
		keywords,
		strongKeywords,
	};
}

function isNoisePath(relativePath: string): boolean {
	const norm = relativePath.replace(/\\/g, '/');
	return NOISE_PATH.test(norm) || NOISE_FILE.test(path.basename(norm));
}

function pathBonus(relativePath: string, strongKeywords: string[]): number {
	const base = path.basename(relativePath).toLowerCase();
	const full = relativePath.replace(/\\/g, '/').toLowerCase();
	let bonus = 0;
	for (const k of strongKeywords) {
		if (base.includes(k) || full.includes(`/${k}`)) {
			bonus += 20;
		}
	}
	if (/controller|service|handler|route|assignment|middleware|usecase|provider/i.test(base)) {
		bonus += 8;
	}
	if (isNoisePath(relativePath)) {
		bonus -= 40;
	}
	return bonus;
}

async function rgFiles(
	rootPath: string,
	pattern: string,
	limit: number,
	fixedString = false
): Promise<string[]> {
	try {
		const args = [
			'-l',
			'-i',
			'--max-count',
			'1',
			...EXCLUDE_GLOBS.flatMap((g) => ['--glob', g]),
			...(fixedString ? ['-F'] : []),
			pattern,
			'.',
		];
		const { stdout } = await execFileAsync('rg', args, {
			cwd: rootPath,
			maxBuffer: 2 * 1024 * 1024,
			windowsHide: true,
			shell: process.platform === 'win32',
			timeout: 8000,
		});
		return stdout
			.split(/\r?\n/)
			.map((line) => line.trim().replace(/^\.\//, ''))
			.filter(Boolean)
			.slice(0, limit);
	} catch {
		return [];
	}
}

async function rgSymbolLines(
	rootPath: string,
	symbol: string,
	limit: number
): Promise<Array<{ relativePath: string; line: number; lineText: string }>> {
	try {
		const args = [
			'-n',
			'-i',
			'--max-count',
			'3',
			...EXCLUDE_GLOBS.flatMap((g) => ['--glob', g]),
			'--glob',
			'*.{ts,tsx,js,jsx,mjs,cjs}',
			'-F',
			symbol,
			'.',
		];
		const { stdout } = await execFileAsync('rg', args, {
			cwd: rootPath,
			maxBuffer: 2 * 1024 * 1024,
			windowsHide: true,
			shell: process.platform === 'win32',
			timeout: 8000,
		});
		return stdout
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean)
			.map((line) => {
				const m = line.match(/^(.+?):(\d+):(.*)$/);
				if (!m) {
					return undefined;
				}
				return {
					relativePath: m[1].replace(/^\.\//, '').replace(/\\/g, '/'),
					line: Number(m[2]),
					lineText: m[3].trim().slice(0, 220),
				};
			})
			.filter((x): x is { relativePath: string; line: number; lineText: string } =>
				Boolean(x)
			)
			.slice(0, limit);
	} catch {
		return [];
	}
}

function classifySymbolLine(symbol: string, lineText: string): 'definition' | 'call' | 'other' {
	const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const defPatterns = [
		new RegExp(`\\b(export\\s+)?(async\\s+)?function\\s+${escaped}\\b`),
		new RegExp(`\\b(export\\s+)?(const|let|var)\\s+${escaped}\\s*=`),
		new RegExp(`\\b${escaped}\\s*[=:]\\s*(\\(|async\\s*\\(|function\\b)`),
		new RegExp(`\\b(class|interface|type|enum)\\s+${escaped}\\b`),
		new RegExp(`\\bexport\\s+\\{[^}]*\\b${escaped}\\b`),
	];
	if (defPatterns.some((re) => re.test(lineText))) {
		return 'definition';
	}
	if (new RegExp(`\\b${escaped}\\s*\\(`).test(lineText)) {
		return 'call';
	}
	return 'other';
}

function scoreSymbolHit(h: SymbolHit): number {
	let s = 0;
	if (h.kind === 'definition') {
		s += 20;
	} else if (h.kind === 'call') {
		s += 4;
	}
	if (/\b(function|const|class|export|async)\b/.test(h.lineText)) {
		s += 5;
	}
	if (h.relativePath.toLowerCase().includes(h.symbol.toLowerCase())) {
		s += 8;
	}
	if (/assignment|helper|util|service|controller|script|seed/i.test(h.relativePath)) {
		s += 3;
	}
	if (isNoisePath(h.relativePath)) {
		s -= 10;
	}
	return s;
}

async function mapPool<T, R>(
	items: T[],
	concurrency: number,
	fn: (item: T) => Promise<R>
): Promise<R[]> {
	const results: R[] = [];
	let index = 0;
	const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
		while (index < items.length) {
			const current = index;
			index += 1;
			results[current] = await fn(items[current]);
		}
	});
	await Promise.all(workers);
	return results;
}

export async function searchRepoHints(ticket: TicketContext): Promise<RepoFileHint[]> {
	const roots = getSearchRoots();
	if (roots.length === 0) {
		return [];
	}

	const { phrases, symbols, strongKeywords } = extractSearchTerms(ticket);
	const scores = new Map<string, RepoFileHint>();

	const bump = (
		repo: string,
		relativePath: string,
		points: number,
		matchedOn: string
	) => {
		const norm = relativePath.replace(/\\/g, '/');
		let pts = points + pathBonus(norm, strongKeywords);
		if (isNoisePath(norm) && pts > 0) {
			pts = Math.min(pts, 3);
		}
		if (pts <= 0) {
			return;
		}
		const key = `${repo}::${norm}`;
		const existing = scores.get(key);
		if (existing) {
			existing.score += pts;
			if (!existing.matchedOn.includes(matchedOn)) {
				existing.matchedOn = `${existing.matchedOn}, ${matchedOn}`;
			}
			return;
		}
		scores.set(key, {
			repo,
			relativePath: norm,
			score: pts,
			matchedOn,
		});
	};

	// Keep query count bounded so umbrella workspaces (eassist) don't hang
	const queryPhrases = phrases.slice(0, 4);
	const querySymbols = symbols.slice(0, 10);
	const queryKeywords = strongKeywords.slice(0, 6);

	type Job = {
		rootLabel: string;
		rootPath: string;
		kind: 'phrase' | 'symbol' | 'keyword';
		term: string;
		points: number;
	};

	const jobs: Job[] = [];
	for (const root of roots) {
		for (const phrase of queryPhrases) {
			jobs.push({
				rootLabel: root.label,
				rootPath: root.rootPath,
				kind: 'phrase',
				term: phrase,
				points: 25,
			});
		}
		for (const symbol of querySymbols) {
			jobs.push({
				rootLabel: root.label,
				rootPath: root.rootPath,
				kind: 'symbol',
				term: symbol,
				points: 18,
			});
		}
		for (const keyword of queryKeywords) {
			jobs.push({
				rootLabel: root.label,
				rootPath: root.rootPath,
				kind: 'keyword',
				term: keyword,
				points: 8,
			});
		}
	}

	await mapPool(jobs, 6, async (job) => {
		const files = await rgFiles(job.rootPath, job.term, 20, true);
		for (const rel of files) {
			bump(job.rootLabel, rel, job.points, `${job.kind}:${job.term}`);
		}
	});

	return [...scores.values()]
		.sort((a, b) => b.score - a.score)
		.slice(0, 80);
}

export async function searchSymbolHits(ticket: TicketContext): Promise<SymbolHit[]> {
	const roots = getSearchRoots();
	const { phrases, symbols } = extractSearchTerms(ticket);
	const hits: SymbolHit[] = [];
	const seen = new Set<string>();

	const queries = [
		...symbols.slice(0, 12),
		...phrases.slice(0, 4).flatMap((p) => {
			const compact = p.replace(/\s+/g, '');
			return compact !== p ? [compact] : [];
		}),
	];

	type Job = { label: string; rootPath: string; symbol: string };
	const jobs: Job[] = [];
	for (const root of roots) {
		for (const symbol of queries) {
			jobs.push({ label: root.label, rootPath: root.rootPath, symbol });
		}
	}

	await mapPool(jobs, 6, async (job) => {
		const lines = await rgSymbolLines(job.rootPath, job.symbol, 8);
		for (const hit of lines) {
			if (isNoisePath(hit.relativePath)) {
				continue;
			}
			const kind = classifySymbolLine(job.symbol, hit.lineText);
			const key = `${job.label}:${hit.relativePath}:${hit.line}:${job.symbol}`;
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			hits.push({
				repo: job.label,
				relativePath: hit.relativePath,
				symbol: job.symbol,
				line: hit.line,
				lineText: hit.lineText,
				kind,
			});
		}
	});

	// Prefer definition sites over call sites (e.g. ncotAssignment.ts over controller call)
	hits.sort((a, b) => scoreSymbolHit(b) - scoreSymbolHit(a));

	// Deduplicate: keep best hit per repo+symbol, then a few strong extras
	const bestBySymbol = new Map<string, SymbolHit>();
	const extras: SymbolHit[] = [];
	for (const h of hits) {
		const key = `${h.repo.toLowerCase()}::${h.symbol.toLowerCase()}`;
		const existing = bestBySymbol.get(key);
		if (!existing) {
			bestBySymbol.set(key, h);
			continue;
		}
		if (scoreSymbolHit(h) > scoreSymbolHit(existing)) {
			extras.push(existing);
			bestBySymbol.set(key, h);
		} else if (h.relativePath !== existing.relativePath) {
			extras.push(h);
		}
	}
	const ranked = [...bestBySymbol.values(), ...extras]
		.sort((a, b) => scoreSymbolHit(b) - scoreSymbolHit(a))
		.slice(0, 50);

	return ranked;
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

export function formatSymbolHits(hits: SymbolHit[]): string {
	if (hits.length === 0) {
		return 'No symbol/definition hits found.';
	}
	return hits
		.map((h, i) => {
			const kind = h.kind ? ` (${h.kind})` : '';
			return `${i + 1}. ${h.repo}:${h.relativePath}:${h.line}  [${h.symbol}]${kind}  ${h.lineText}`;
		})
		.join('\n');
}
