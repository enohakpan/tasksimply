import type {
	AnalysisCorrection,
	AnalysisResult,
	EvidenceBundle,
	Subtask,
	SubtaskStatus,
	TaskSimplyConfig,
	TicketContext,
} from './types';
import { formatGithubEvidence } from './github';
import { formatLocalEvidence } from './gitLocal';
import { formatRepoHints, formatSymbolHits } from './repoSearch';
import {
	formatFileSnippets,
	formatTicketCommits,
	ticketLooksDone,
} from './evidence';
import {
	formatVerifiedPaths,
	preferredReposFromTicket,
	repairWherePath,
	summarizeLocalChangedFiles,
	type VerifiedPath,
} from './pathResolve';
import {
	alignGenericTicketSubtask,
	alignOracleDayCountSubtask,
	alignSubtaskToScenario,
	buildExtraTicketGuides,
	buildOracleDayCountGuide,
	buildScenarioRoleGuide,
	dedupeScenarioSubtasks,
	ticketNeedsNcotScenarioMap,
	ticketNeedsOracleDayCountMap,
} from './scenarioAlign';
import {
	hasFeatureImplementationProof,
	hasTicketKeyCommits,
	looksLikeFalseDayCountProof,
} from './implementationProof';

interface AgentJson {
	ticketTitle?: string;
	subtasks?: Array<{
		title?: string;
		status?: string;
		description?: string;
		where?: string;
		evidence?: string;
	}>;
	notes?: string;
}

function normalizeStatus(value: unknown): SubtaskStatus {
	const raw = String(value ?? '')
		.trim()
		.toLowerCase();
	if (raw === 'completed' || raw === 'complete' || raw === 'done') {
		return 'completed';
	}
	if (raw === 'partial' || raw === 'partially' || raw === 'in_progress' || raw === 'in-progress') {
		return 'partial';
	}
	return 'incomplete';
}

function buildPrompt(
	ticket: TicketContext,
	evidence: EvidenceBundle,
	previousTitles: string[],
	verifiedPaths: VerifiedPath[],
	correction?: AnalysisCorrection
): { system: string; user: string } {
	const done = ticketLooksDone(ticket);
	const preferredRepos = preferredReposFromTicket(ticket);
	const isNcot = ticketNeedsNcotScenarioMap(ticket);
	const isOracleDay = ticketNeedsOracleDayCountMap(ticket);
	const scenarioGuide = [
		buildScenarioRoleGuide(ticket, verifiedPaths),
		buildOracleDayCountGuide(ticket, verifiedPaths),
		buildExtraTicketGuides(ticket, verifiedPaths),
	]
		.filter(Boolean)
		.join('\n\n');

	const hasKeyCommits = hasTicketKeyCommits(evidence);
	const hasProof = hasFeatureImplementationProof(ticket, evidence);

	const system = [
		'You are TaskSimply, a precise code auditor for Jira subtasks.',
		'Use the REAL ticket summary/description as product intent.',
		'',
		'PATH DISCIPLINE (critical):',
		'- Follow the ticket’s feature path, not filename/symbol adjacency.',
		'- Weak symbols (Cards, scCards, Team, Count, Page) are NOT evidence of completion.',
		'- Prefer the component that renders the thing (e.g. Card.jsx) over list pages/services that merely mention “cards”.',
		'- Prefer pipeline domain services over reporting aggregators when the ticket is UI/state.',
		'- Do not invent Mongo/seed/ops subtasks unless the ticket explicitly requires persisted data AND a related script exists.',
		'- Remote branches / git history that touch related filenames without implementing the feature ⇒ incomplete.',
		'',
		'WHERE RULES:',
		'- Where MUST be copied EXACTLY from verifiedPaths (format: "repo: path/to/file").',
		'- Never invent a repo name.',
		'- Prefer preferredRepos when listed.',
		'- Skip ROLE=reject* paths in verifiedPaths.',
		'',
		'STATUS RULES (hard):',
		'- Default to incomplete when unsure.',
		'- completed ONLY when implementationSnippets or ticketCommits prove THIS feature (ticket key in commits, or distinctive feature identifiers in code).',
		'- File exists / symbol name collision / weekly reporting counts / aging flags (daysDiff>=121) are NOT completion.',
		!hasKeyCommits
			? '- ticketCommits is empty for this key: do NOT mark completed from remote branch adjacency.'
			: '- ticketCommits mention this key — use those files as primary Where candidates.',
		!hasProof
			? '- No feature-proof anchors found in snippets yet: statuses should be incomplete (plan the work, do not declare done).'
			: '- Feature-proof anchors found — credit real implementation honestly.',
		'- partial only when part of the acceptance path is clearly done and another required branch is missing.',
		done
			? '- Jira Done/Closed still requires proof; do not auto-complete from status alone.'
			: '- Open tickets: plan accurately; do not inflate completion.',
		isNcot
			? [
					'',
					'NCOT-ONLY RULES (this ticket only):',
					'- Runtime create/menu → tickets/controller.ts; helpers in ncotAssignment.ts; Pearl Force NCOT UI ≠ create menu item; seed is ops/partial.',
				].join('\n')
			: '',
		isOracleDay
			? [
					'',
					'ORACLE DAY-COUNT RULES (this ticket only):',
					'- UI → Card.jsx (new-sc cards); pipeline → new-sc-service.js isActive/isPaused.',
					'- REJECT reporting-new-sc-service.js and seed-tasks-team-roster.js.',
					'- No Mongo seed subtask unless storing a counter is explicitly required.',
				].join('\n')
			: '',
		scenarioGuide ? `\n${scenarioGuide}` : '',
		correction
			? [
					'',
					'USER CORRECTION (highest priority):',
					'- The user is correcting a previous plan that got something wrong.',
					'- Treat their correction as ground truth when it conflicts with your earlier scoring, titles, paths, or statuses.',
					'- Reason about WHY the previous plan was wrong, then return a full revised subtask list (not a diff).',
					'- Add, remove, merge, or rewrite subtasks they say are wrong or missing.',
					'- If they name the correct file, put Where on that verifiedPaths entry (or the closest verified path).',
					'- If they say work is done / not done, set status accordingly and cite evidence.',
					'- Honor previous subtasks marked statusSource=user unless the new correction contradicts them.',
					'- Do not ignore the ticket; fold the correction into a coherent plan.',
				].join('\n')
			: '',
		'Return ONLY valid JSON.',
	]
		.filter(Boolean)
		.join('\n');

	const user = JSON.stringify(
		{
			ticket: {
				key: ticket.key,
				summary: ticket.summary,
				description: ticket.description.slice(0, 12000),
				status: ticket.status,
				issueType: ticket.issueType,
				jiraFetched: ticket.jiraFetched,
			},
			preferredRepos,
			previousTitles,
			implementationProof: {
				hasTicketKeyCommits: hasKeyCommits,
				hasFeatureAnchorsInSnippets: hasProof,
				note: hasProof
					? 'Feature anchors or ticket-key commits present.'
					: 'No ticket-key commits and no distinctive feature anchors in snippets — treat as NOT implemented.',
			},
			scenarioRoleGuide: scenarioGuide || undefined,
			verifiedPaths: formatVerifiedPaths(verifiedPaths).slice(0, 9000),
			topPriorityChangedFiles: summarizeLocalChangedFiles(evidence.local).slice(
				0,
				5000
			),
			symbolHits: formatSymbolHits(evidence.symbolHits ?? []).slice(0, 7000),
			implementationSnippets: formatFileSnippets(evidence.fileSnippets ?? []).slice(
				0,
				12000
			),
			ticketCommits: formatTicketCommits(evidence.ticketCommits ?? []).slice(0, 5000),
			repoSearchHits: formatRepoHints(evidence.repoHints ?? []).slice(0, 5000),
			localEvidence: formatLocalEvidence(evidence.local).slice(0, 6000),
			githubEvidence: formatGithubEvidence(evidence.github).slice(0, 3000),
			userCorrection: correction
				? {
						message: correction.message,
						previousSubtasks: correction.previous.subtasks.map((subtask) => ({
							title: subtask.title,
							status: subtask.status,
							statusSource: subtask.statusSource ?? 'agent',
							description: subtask.description,
							where: subtask.where,
							evidence: subtask.evidence,
						})),
						previousNotes: correction.previous.notes,
					}
				: undefined,
			schema: {
				ticketTitle: 'string',
				subtasks: [
					{
						title: 'string',
						description: 'short string',
						where: 'MUST be exact verifiedPaths entry',
						status: 'completed|partial|incomplete',
						evidence: 'cite symbol + repo/path that proves THIS feature',
					},
				],
				notes: 'optional string',
			},
		},
		null,
		2
	);

	return { system, user };
}

function applyProofGate(
	sub: Subtask,
	ticket: TicketContext,
	evidence: EvidenceBundle
): Subtask {
	if (sub.status !== 'completed' && sub.status !== 'partial') {
		return sub;
	}
	const proved =
		hasFeatureImplementationProof(ticket, evidence) &&
		!looksLikeFalseDayCountProof(evidence);
	if (proved && hasTicketKeyCommits(evidence)) {
		return sub;
	}
	// NCOT alignment may force completed when symbols exist — only allow if proof
	if (ticketNeedsNcotScenarioMap(ticket) && proved) {
		return sub;
	}
	if (!proved) {
		return {
			...sub,
			status: 'incomplete',
			evidence:
				sub.evidence.includes('not implemented') ||
				sub.evidence.includes('No onboarding')
					? sub.evidence
					: `${sub.evidence} — downgraded: no ticket-key commits / feature-proof anchors (symbol adjacency is not completion)`,
		};
	}
	// Proof anchors exist but no ticket commits:
	// allow completed when Jira is already far along; otherwise partial.
	const jiraDoneish = /ready for release|code review|done|closed|resolved|complete/i.test(
		ticket.status ?? ''
	);
	if (sub.status === 'completed' && !hasTicketKeyCommits(evidence)) {
		if (jiraDoneish && proved) {
			return sub;
		}
		return {
			...sub,
			status: 'partial',
			evidence: `${sub.evidence} — anchors present but no ${ticket.key ?? 'ticket'} commits; verify before calling done`,
		};
	}
	return sub;
}

function coerceResult(
	parsed: AgentJson,
	ticket: TicketContext,
	verifiedPaths: VerifiedPath[],
	evidence: EvidenceBundle,
	correctionMode = false
): AnalysisResult {
	let subtasks: Subtask[] = (parsed.subtasks ?? [])
		.map((item) => {
			const title = (item.title ?? '').trim();
			const description =
				(item.description ?? '').trim() ||
				'Implement this part of the ticket in the most relevant existing area.';
			const evidenceText = (item.evidence ?? 'none found').trim() || 'none found';
			const where = repairWherePath(
				(item.where ?? 'none found').trim() || 'none found',
				verifiedPaths
			);
			let sub: Subtask = {
				title,
				description,
				where,
				status: normalizeStatus(item.status),
				evidence: evidenceText,
			};
			if (correctionMode) {
				return sub;
			}
			if (ticketNeedsNcotScenarioMap(ticket)) {
				sub = alignSubtaskToScenario(sub, verifiedPaths);
				sub.where = repairWherePath(sub.where, verifiedPaths);
			}
			if (ticketNeedsOracleDayCountMap(ticket)) {
				const aligned = alignOracleDayCountSubtask(sub, verifiedPaths);
				if (aligned === null) {
					return null;
				}
				sub = aligned;
				sub.where = repairWherePath(sub.where, verifiedPaths);
			} else {
				const aligned = alignGenericTicketSubtask(sub, ticket, verifiedPaths);
				if (aligned === null) {
					return null;
				}
				sub = aligned;
				sub.where = repairWherePath(sub.where, verifiedPaths);
			}
			sub = applyProofGate(sub, ticket, evidence);
			return sub;
		})
		.filter((item): item is Subtask => Boolean(item && item.title.length > 0));

	if (!correctionMode && ticketNeedsNcotScenarioMap(ticket)) {
		subtasks = dedupeScenarioSubtasks(subtasks);
		subtasks = ensureRequiredScenarioCoverage(
			subtasks,
			ticket,
			verifiedPaths,
			evidence
		);
	}

	if (!correctionMode && ticketNeedsOracleDayCountMap(ticket)) {
		subtasks = ensureOracleDayCountCoverage(
			subtasks,
			ticket,
			verifiedPaths,
			evidence
		);
	}

	if (subtasks.length === 0) {
		subtasks.push({
			title: 'Investigate and implement ticket requirements',
			description:
				'Break down and implement the ticket using the closest matching files in the workspace.',
			where: repairWherePath('none found', verifiedPaths),
			status: 'incomplete',
			evidence: 'none found',
		});
	}

	const complete = subtasks.filter((s) => s.status === 'completed').length;
	return {
		ticketTitle:
			(parsed.ticketTitle ?? ticket.summary).trim() || ticket.summary,
		parentKey: ticket.key,
		subtasks,
		coverage: {
			complete,
			total: subtasks.length,
		},
		notes: parsed.notes?.trim(),
	};
}

function ensureOracleDayCountCoverage(
	subtasks: Subtask[],
	ticket: TicketContext,
	verified: VerifiedPath[],
	evidence: EvidenceBundle
): Subtask[] {
	const pick = (re: RegExp) => verified.find((v) => re.test(v.relativePath));
	const card = pick(/new-sc.*\/Card\.jsx$/i) || pick(/\/Card\.jsx$/i);
	const service = pick(/(?:^|\/)new-sc-service\.js$/i);

	const cleaned = subtasks.filter(
		(s) => !/reporting-new-sc-service|seed-tasks-team-roster/i.test(s.where)
	);

	if (card && !cleaned.some((s) => /Card\.jsx/i.test(s.where))) {
		cleaned.push({
			title: 'Display onboarding day count on New SC card',
			description:
				'Show a visible onboarding day count on the card UI (not just 121-day aging highlight).',
			where: `${card.repo}: ${card.relativePath}`,
			status: 'incomplete',
			evidence: 'Target Card.jsx — implementation not proven yet',
		});
	}

	if (service && !cleaned.some((s) => /new-sc-service\.js/i.test(s.where))) {
		cleaned.push({
			title: 'Hide day count when card leaves onboarding pipeline',
			description:
				'Stop/hide the counter when archived, completed, or paused (isActive / isPaused).',
			where: `${service.repo}: ${service.relativePath}`,
			status: 'incomplete',
			evidence:
				'Pipeline state in new-sc-service.js — confirm day-count gating exists',
		});
	}

	return cleaned.map((s) => applyProofGate(s, ticket, evidence));
}

/** Ensure critical runtime/persist/UI paths are not dropped after alignment. */
function ensureRequiredScenarioCoverage(
	subtasks: Subtask[],
	ticket: TicketContext,
	verified: VerifiedPath[],
	evidence: EvidenceBundle
): Subtask[] {
	const out = [...subtasks];
	const hasWhere = (re: RegExp) => out.some((s) => re.test(s.where));
	const pick = (re: RegExp) => verified.find((v) => re.test(v.relativePath));

	const ticketsCtrl = pick(/tickets\/controller\.ts$/i);
	const flowCtrl = pick(/flow\/controller\.ts$/i);
	const createModal = pick(/CreateFlowOptionModal/i);
	const updateModal = pick(/UpdateFlowOptionModal/i);
	const slice = pick(/updateFlowOptionSlice/i);
	const flowType = pick(/flowType\.ts$/i);
	const seed = pick(/markNewClientLaunchNcot/i);

	const pushAligned = (sub: Subtask) => {
		const aligned = alignSubtaskToScenario(sub, verified);
		out.push(applyProofGate(aligned, ticket, evidence));
	};

	if (ticketsCtrl && !hasWhere(/tickets\/controller\.ts$/i)) {
		pushAligned({
			title: 'Implement NCOT team assignment on ticket creation',
			description: 'assignNcot on create/intake',
			where: `${ticketsCtrl.repo}: ${ticketsCtrl.relativePath}`,
			status: 'completed',
			evidence: 'assignNcot',
		});
	}

	if (flowCtrl && !hasWhere(/flow\/controller\.ts$/i)) {
		pushAligned({
			title: 'Persist Force NCOT (forceNcot/bay) on flow options',
			description: 'API persistence for forceNcot',
			where: `${flowCtrl.repo}: ${flowCtrl.relativePath}`,
			status: 'completed',
			evidence: 'forceNcot',
		});
	}

	if (createModal && !hasWhere(/CreateFlowOptionModal/i)) {
		pushAligned({
			title: 'Add Force NCOT control to CreateFlowOptionModal',
			description: 'Force NCOT UI',
			where: `${createModal.repo}: ${createModal.relativePath}`,
			status: 'completed',
			evidence: 'forceNcot',
		});
	}

	if (updateModal && !hasWhere(/UpdateFlowOptionModal/i)) {
		pushAligned({
			title: 'Add Force NCOT control to UpdateFlowOptionModal',
			description: 'Force NCOT UI',
			where: `${updateModal.repo}: ${updateModal.relativePath}`,
			status: 'completed',
			evidence: 'forceNcot',
		});
	}

	if (slice && !hasWhere(/updateFlowOptionSlice/i)) {
		out.push(
			applyProofGate(
				{
					title: 'Wire Force NCOT through updateFlowOptionSlice',
					description:
						'Persist Force NCOT from Pearl flowchart UI into the update payload.',
					where: `${slice.repo}: ${slice.relativePath}`,
					status: 'completed',
					evidence: 'forceNcot in updateFlowOptionSlice',
				},
				ticket,
				evidence
			)
		);
	}

	if (flowType && !hasWhere(/flowType\.ts$/i)) {
		out.push(
			applyProofGate(
				{
					title: 'Add forceNcot to Pearl flow option types',
					description: 'Type the Force NCOT flag on flow options.',
					where: `${flowType.repo}: ${flowType.relativePath}`,
					status: 'completed',
					evidence: 'forceNcot in flowType.ts',
				},
				ticket,
				evidence
			)
		);
	}

	if (seed && !hasWhere(/markNewClientLaunchNcot/i)) {
		pushAligned({
			title: 'Ops: mark existing New Client Launch flow option Force NCOT in Mongo',
			description: 'Run seed/update script per env',
			where: `${seed.repo}: ${seed.relativePath}`,
			status: 'partial',
			evidence: 'markNewClientLaunchNcot',
		});
	}

	return dedupeScenarioSubtasks(out);
}

export async function analyzeTask(
	ticket: TicketContext,
	evidence: EvidenceBundle,
	config: TaskSimplyConfig,
	previousTitles: string[] = [],
	verifiedPaths: VerifiedPath[] = [],
	correction?: AnalysisCorrection
): Promise<AnalysisResult> {
	if (!config.openaiApiKey) {
		throw new Error(
			'Missing OpenAI API key. Run “TaskSimply: Set OpenAI API Key”, or set tasksimply.openaiApiKey / OPENAI_API_KEY.'
		);
	}

	if (!ticket.description || ticket.description.length < 20) {
		throw new Error(
			'Ticket description is too thin to plan accurately. Fetch from Jira (set credentials) or paste the full description.'
		);
	}

	const { system, user } = buildPrompt(
		ticket,
		evidence,
		previousTitles,
		verifiedPaths,
		correction
	);
	const response = await fetch('https://api.openai.com/v1/chat/completions', {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${config.openaiApiKey}`,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({
			model: config.openaiModel || 'gpt-4o',
			temperature: 0,
			response_format: { type: 'json_object' },
			messages: [
				{ role: 'system', content: system },
				{ role: 'user', content: user },
			],
		}),
	});

	if (!response.ok) {
		const body = await response.text();
		throw new Error(`OpenAI request failed (${response.status}): ${body.slice(0, 400)}`);
	}

	const data = (await response.json()) as {
		choices?: Array<{ message?: { content?: string } }>;
	};
	const content = data.choices?.[0]?.message?.content;
	if (!content) {
		throw new Error('OpenAI returned an empty response.');
	}

	let parsed: AgentJson;
	try {
		parsed = JSON.parse(content) as AgentJson;
	} catch {
		throw new Error(`OpenAI returned non-JSON content: ${content.slice(0, 200)}`);
	}

	return coerceResult(parsed, ticket, verifiedPaths, evidence, Boolean(correction));
}
