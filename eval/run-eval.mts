/**
 * Offline accuracy eval: run TaskSimply agent against golden tickets.
 *
 * Usage (from TaskSimply root):
 *   npx tsx eval/run-eval.mts
 *   npx tsx eval/run-eval.mts --only=OR-497,INT-2210
 *
 * Requires: .env OPENAI_API_KEY + Jira (fixtures already cached) + eassist at EASSIST_ROOT.
 */
import { createRequire } from 'module';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const { root: eassistRoot } = require('./vscode-mock.cjs');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function loadEnv(): void {
	const envPath = path.join(repoRoot, '.env');
	if (!fs.existsSync(envPath)) {
		return;
	}
	for (const raw of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#') || !line.includes('=')) {
			continue;
		}
		const eq = line.indexOf('=');
		const key = line.slice(0, eq).trim();
		let val = line.slice(eq + 1).trim();
		if (
			(val.startsWith('"') && val.endsWith('"')) ||
			(val.startsWith("'") && val.endsWith("'"))
		) {
			val = val.slice(1, -1);
		}
		if (!process.env[key]) {
			process.env[key] = val;
		}
	}
}

loadEnv();

const {
	analyzeTask,
} = await import('../src/agent.ts');
const {
	searchRepoHints,
	searchSymbolHits,
} = await import('../src/repoSearch.ts');
const {
	collectFileSnippets,
	collectTicketCommits,
} = await import('../src/evidence.ts');
const { collectLocalChanges } = await import('../src/gitLocal.ts');
const {
	buildVerifiedPaths,
	collectCompanionPaths,
	collectRecentTouchedFiles,
	filterEvidenceByPreference,
} = await import('../src/pathResolve.ts');
const { formatForJira } = await import('../src/format.ts');

type GoldenTicket = {
	key: string;
	confidence: string;
	mustIncludeWhere: Array<{ id: string; pathIncludes: string }>;
	niceToHaveWhere?: Array<{ id: string; pathIncludes: string }>;
	/** At least one substring from the group must appear in some Where. */
	anyOfWhere?: string[][];
	mustRejectWhere: string[];
	maxCompleted?: number;
	minCompleted?: number;
	minCompletedOrPartial?: number;
	statusRules?: Array<{
		id: string;
		whenWhereIncludes?: string;
		allowed?: string[];
	}>;
	notes?: string;
};

type Fixture = {
	key: string;
	summary: string;
	description: string;
	status?: string;
	issueType?: string;
	error?: string;
};

function parseOnly(): Set<string> | null {
	const arg = process.argv.find((a) => a.startsWith('--only='));
	if (!arg) {
		return null;
	}
	return new Set(
		arg
			.slice('--only='.length)
			.split(',')
			.map((s) => s.trim().toUpperCase())
			.filter(Boolean)
	);
}

function scoreTicket(
	golden: GoldenTicket,
	subtasks: Array<{ title: string; where: string; status: string; evidence: string }>
) {
	const checks: Array<{ id: string; pass: boolean; detail: string }> = [];
	const wheres = subtasks.map((s) => s.where);
	const completed = subtasks.filter((s) => s.status === 'completed').length;

	for (const m of golden.mustIncludeWhere) {
		const hit = wheres.some((w) =>
			w.toLowerCase().includes(m.pathIncludes.toLowerCase())
		);
		checks.push({
			id: `include:${m.id}`,
			pass: hit,
			detail: hit
				? `found ${m.pathIncludes}`
				: `MISSING Where containing ${m.pathIncludes}`,
		});
	}

	for (const group of golden.anyOfWhere ?? []) {
		const hit = wheres.some((w) =>
			group.some((g) => w.toLowerCase().includes(g.toLowerCase()))
		);
		checks.push({
			id: `anyOf:${group.join('|')}`,
			pass: hit,
			detail: hit
				? `found one of ${group.join(' | ')}`
				: `MISSING any of ${group.join(' | ')}`,
		});
	}

	for (const m of golden.niceToHaveWhere ?? []) {
		const hit = wheres.some((w) =>
			w.toLowerCase().includes(m.pathIncludes.toLowerCase())
		);
		checks.push({
			id: `nice:${m.id}`,
			pass: hit,
			detail: hit
				? `found ${m.pathIncludes}`
				: `optional miss: ${m.pathIncludes}`,
		});
	}

	for (const bad of golden.mustRejectWhere) {
		const hit = wheres.some((w) => w.toLowerCase().includes(bad.toLowerCase()));
		checks.push({
			id: `reject:${bad}`,
			pass: !hit,
			detail: hit ? `REJECTED path used as Where: ${bad}` : `ok (no ${bad})`,
		});
	}

	if (typeof golden.maxCompleted === 'number') {
		checks.push({
			id: 'maxCompleted',
			pass: completed <= golden.maxCompleted,
			detail: `completed=${completed} max=${golden.maxCompleted}`,
		});
	}
	if (typeof golden.minCompleted === 'number') {
		checks.push({
			id: 'minCompleted',
			pass: completed >= golden.minCompleted,
			detail: `completed=${completed} min=${golden.minCompleted}`,
		});
	}
	if (typeof golden.minCompletedOrPartial === 'number') {
		const doneish = subtasks.filter(
			(s) => s.status === 'completed' || s.status === 'partial'
		).length;
		checks.push({
			id: 'minCompletedOrPartial',
			pass: doneish >= golden.minCompletedOrPartial,
			detail: `completed+partial=${doneish} min=${golden.minCompletedOrPartial}`,
		});
	}

	for (const rule of golden.statusRules ?? []) {
		if (rule.whenWhereIncludes && rule.allowed) {
			const matches = subtasks.filter((s) =>
				s.where.toLowerCase().includes(rule.whenWhereIncludes!.toLowerCase())
			);
			if (matches.length === 0) {
				continue;
			}
			const bad = matches.filter((s) => !rule.allowed!.includes(s.status));
			checks.push({
				id: `status:${rule.id}`,
				pass: bad.length === 0,
				detail:
					bad.length === 0
						? `status ok for ${rule.whenWhereIncludes}`
						: `bad status on ${rule.whenWhereIncludes}: ${bad.map((b) => b.status).join(',')}`,
			});
		}
	}

	// INT-2210 / general: New Client Launch runtime must not point at seed
	if (golden.key === 'INT-2210') {
		const badMenu = subtasks.filter(
			(s) =>
				/new client launch/i.test(s.title) &&
				!/ops|seed|mongo|stamp|mark/i.test(s.title) &&
				/markNewClientLaunchNcot|scripts\//i.test(s.where)
		);
		checks.push({
			id: 'menu-not-seed',
			pass: badMenu.length === 0,
			detail:
				badMenu.length === 0
					? 'menu path not on seed'
					: `menu subtask(s) pointed at seed: ${badMenu.map((b) => b.title).join('; ')}`,
		});
	}

	const required = checks.filter((c) => !c.id.startsWith('nice:'));
	const passed = required.filter((c) => c.pass).length;
	const failed = required.filter((c) => !c.pass);

	return {
		passed,
		total: required.length,
		ok: failed.length === 0,
		checks,
		completed,
		subtaskCount: subtasks.length,
	};
}

async function runOne(fixture: Fixture, golden: GoldenTicket) {
	const ticket = {
		key: fixture.key,
		summary: fixture.summary,
		description: fixture.description,
		status: fixture.status,
		issueType: fixture.issueType,
		source: 'url' as const,
		jiraFetched: true,
	};

	const config = {
		openaiApiKey: process.env.OPENAI_API_KEY || '',
		openaiModel: process.env.OPENAI_MODEL || 'gpt-4o',
		jiraBaseUrl: process.env.JIRA_BASE_URL || '',
		jiraEmail: process.env.JIRA_EMAIL || '',
		jiraApiToken: process.env.JIRA_API_TOKEN || '',
		gitBaseBranch: process.env.GIT_BASE_BRANCH || 'main',
		enableGithubScan: false,
		reportReviewerName: 'Luke',
	};

	if (!config.openaiApiKey) {
		throw new Error('Missing OPENAI_API_KEY');
	}

	const local = await collectLocalChanges(config.gitBaseBranch);
	const repoHints = await searchRepoHints(ticket);
	const symbolHits = await searchSymbolHits(ticket);
	const recentTouched = await collectRecentTouchedFiles(ticket);
	const companions = await collectCompanionPaths(ticket);
	const ticketCommits = await collectTicketCommits(ticket.key);
	const fileSnippets = await collectFileSnippets(
		repoHints,
		ticket,
		symbolHits,
		14
	);
	const github: never[] = [];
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

	const result = await analyzeTask(ticket, evidence, config, [], verifiedPaths);
	const scored = scoreTicket(golden, result.subtasks);

	return {
		key: fixture.key,
		confidence: golden.confidence,
		scored,
		result,
		formatted: formatForJira(result),
		meta: {
			eassistRoot,
			localRepos: local.map((r) => r.label),
			verifiedTop: verifiedPaths.slice(0, 12).map((v) => `${v.repo}: ${v.relativePath}`),
			ticketCommits: (ticketCommits ?? []).map((c) => ({
				repo: c.repo,
				n: c.commits.length,
			})),
		},
	};
}

async function main() {
	const only = parseOnly();
	const goldens = JSON.parse(
		fs.readFileSync(path.join(__dirname, 'goldens.json'), 'utf8')
	) as { tickets: GoldenTicket[] };
	const fixtures = JSON.parse(
		fs.readFileSync(path.join(__dirname, 'jira-fixtures-raw.json'), 'utf8')
	) as Fixture[];

	const fixtureByKey = new Map(fixtures.map((f) => [f.key.toUpperCase(), f]));
	const selected = goldens.tickets.filter(
		(g) => !only || only.has(g.key.toUpperCase())
	);

	console.log(`Workspace: ${eassistRoot}`);
	console.log(`Running ${selected.length} ticket(s)…\n`);

	const reports = [];
	for (const golden of selected) {
		const fixture = fixtureByKey.get(golden.key.toUpperCase());
		if (!fixture || fixture.error) {
			console.log(`SKIP ${golden.key}: no fixture`);
			continue;
		}
		console.log(`→ ${golden.key}: ${fixture.summary}`);
		const started = Date.now();
		try {
			const report = await runOne(fixture, golden);
			const ms = Date.now() - started;
			const mark = report.scored.ok ? 'PASS' : 'FAIL';
			console.log(
				`  ${mark} ${report.scored.passed}/${report.scored.total} required checks (${ms}ms)`
			);
			for (const c of report.scored.checks.filter((x) => !x.pass)) {
				console.log(`    ✗ ${c.id}: ${c.detail}`);
			}
			for (const s of report.result.subtasks) {
				console.log(
					`    - [${s.status}] ${s.title}\n      Where: ${s.where}`
				);
			}
			reports.push({ ...report, ms });
		} catch (err) {
			console.log(`  ERROR: ${(err as Error).message}`);
			reports.push({
				key: golden.key,
				error: (err as Error).message,
				scored: { ok: false, passed: 0, total: 0, checks: [] },
			});
		}
		console.log('');
	}

	const outPath = path.join(__dirname, 'last-report.json');
	fs.writeFileSync(outPath, JSON.stringify(reports, null, 2));

	const passCount = reports.filter((r) => r.scored?.ok).length;
	console.log('======== SUMMARY ========');
	console.log(`${passCount}/${reports.length} tickets passed`);
	console.log(`Report: ${outPath}`);
	process.exitCode = passCount === reports.length ? 0 : 1;
}

await main();
