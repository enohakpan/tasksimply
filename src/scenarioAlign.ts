import type { Subtask, SubtaskStatus, TicketContext } from './types';
import type { VerifiedPath } from './pathResolve';

export type ScenarioKind =
	| 'create_intake'
	| 'menu_ncl'
	| 'consistent_tag'
	| 'persist_flow'
	| 'force_ncot_ui'
	| 'ops_seed'
	| 'other';

function findPath(verified: VerifiedPath[], re: RegExp): VerifiedPath | undefined {
	return verified.find((v) => re.test(v.relativePath));
}

function formatWhere(v: VerifiedPath | undefined): string | undefined {
	return v ? `${v.repo}: ${v.relativePath}` : undefined;
}

/** Ticket looks like NCOT / New Client Launch / Force NCOT work. */
export function ticketNeedsNcotScenarioMap(ticket: TicketContext): boolean {
	const text = `${ticket.summary}\n${ticket.description}`;
	return (
		/\b(ncot|nclt|noi)\b/i.test(text) ||
		/new client launch/i.test(text) ||
		/force\s*ncot/i.test(text)
	);
}

/**
 * Role map for the model: runtime paths vs helpers vs ops.
 * Only includes files that exist in verifiedPaths.
 */
export function buildScenarioRoleGuide(
	ticket: TicketContext,
	verified: VerifiedPath[]
): string {
	if (!ticketNeedsNcotScenarioMap(ticket)) {
		return '';
	}

	const ticketsCtrl = formatWhere(findPath(verified, /tickets\/controller\.ts$/i));
	const flowCtrl = formatWhere(findPath(verified, /flow\/controller\.ts$/i));
	const helper = formatWhere(findPath(verified, /ncotAssignment\.ts$/i));
	const seed = formatWhere(findPath(verified, /markNewClientLaunchNcot/i));
	const createModal = formatWhere(findPath(verified, /CreateFlowOptionModal/i));
	const updateModal = formatWhere(findPath(verified, /UpdateFlowOptionModal/i));
	const slice = formatWhere(findPath(verified, /updateFlowOptionSlice/i));
	const flowType = formatWhere(findPath(verified, /flowType\.ts$/i));

	const lines = [
		'SCENARIO → FILE MAP (mandatory for this ticket; do not invent alternate Wheres):',
		ticketsCtrl
			? `- Scenario 1 ticket creation / existing NCOT intake: Where=${ticketsCtrl}; Evidence=assignNcot. Helper module is NOT the create path.`
			: undefined,
		ticketsCtrl
			? `- Scenario 2 New Client Launch menu selection (runtime): Where=${ticketsCtrl}; Evidence=selectFlowOption calling shouldForceNcot. NEVER use the seed script as Where for this.`
			: undefined,
		helper
			? `- Helper predicates/builders: ${helper} (shouldForceNcot, isNewClientLaunchMessage, buildNcotAssignmentUpdate). Cite in Evidence when relevant; Where for create/menu remains tickets controller.`
			: undefined,
		ticketsCtrl || helper
			? `- Consistent tagging: Evidence=buildNcotAssignmentUpdate / assignNcot setting isNclt + hdTeam:NCOT. Where=${helper ?? ticketsCtrl}. NEVER use *.test.* as Where for the feature.`
			: undefined,
		flowCtrl
			? `- Persist forceNcot/bay on flow options (API): Where=${flowCtrl}; Evidence=createFlowOption / update that stores forceNcot.`
			: undefined,
		createModal || updateModal
			? `- Force NCOT control in Pearl flowchart UI (menu item already exists in Mongo — do NOT title as “create New Client Launch”): Where=${[createModal, updateModal, slice, flowType].filter(Boolean).join(' | ')}; mark completed if Force NCOT control exists.`
			: undefined,
		seed
			? `- Ops only — update existing “New Client Launch” flowOptionBases in Mongo: Where=${seed}. Title must say update/stamp existing option (not seed new). Status=partial (script exists; still must run per env). Do not reuse this Where for Scenario 2.`
			: undefined,
		'- Filename pattern matching is forbidden: NewClientLaunch in a script ≠ menu runtime path; CreateFlowOptionModal ≠ creating the menu item.',
	];

	return lines.filter(Boolean).join('\n');
}

export function detectScenario(
	title: string,
	description: string,
	evidence: string,
	where: string
): ScenarioKind {
	const titleDesc = `${title}\n${description}`;
	const blob = `${titleDesc}\n${evidence}\n${where}`;

	const titleIsOps =
		/\b(seed|mongo|ops|database|flowOptionBases|stamp|mark\s)/i.test(title) ||
		(/script/i.test(title) && /new client launch|ncot|flow/i.test(title));
	const titleIsMenuRuntime =
		/new client launch/i.test(title) &&
		/(assign|ticket|menu|select|runtime|intake)/i.test(title) &&
		!titleIsOps;
	const titleIsCreate =
		/(ticket creation|on create|intake|new office|existing NCOT)/i.test(title) ||
		(/assign/i.test(title) && /creat/i.test(title) && !/new client launch/i.test(title));
	const titleIsTag =
		/consistent tag|tagging|isNclt|hdTeam/i.test(title);
	const titleIsUi =
		/Force NCOT|flowchart|modal|flow option.*(UI|control)/i.test(title) ||
		(/Create flow option|Update flow option/i.test(title) &&
			!/persist|API|backend|oyster/i.test(title));
	const titleIsPersist =
		/persist|forceNcot\/bay|flow options? (API|backend|controller)/i.test(title) ||
		(/flow option/i.test(title) && /oyster|backend|API/i.test(titleDesc));

	if (titleIsOps || (/markNewClientLaunchNcot|scripts\//i.test(where) && /seed|mongo|script|ops/i.test(titleDesc))) {
		return 'ops_seed';
	}
	if (titleIsMenuRuntime || (/new client launch/i.test(titleDesc) && /menu|selectFlow|assign.*ticket/i.test(titleDesc) && !/seed|mongo|script/i.test(title))) {
		return 'menu_ncl';
	}
	if (titleIsCreate) {
		return 'create_intake';
	}
	if (titleIsTag || (/consistent/i.test(titleDesc) && /tag|NCOT/i.test(titleDesc))) {
		return 'consistent_tag';
	}
	if (titleIsPersist) {
		return 'persist_flow';
	}
	if (
		titleIsUi ||
		/CreateFlowOptionModal|UpdateFlowOptionModal|updateFlowOptionSlice|flowType/i.test(blob)
	) {
		return 'force_ncot_ui';
	}
	if (/new client launch/i.test(titleDesc) && /scripts\/|markNewClientLaunch/i.test(where)) {
		return 'menu_ncl'; // mis-filed onto seed → treat as menu runtime
	}
	return 'other';
}

function withWhere(
	sub: Subtask,
	where: string | undefined,
	evidence: string,
	status?: SubtaskStatus,
	title?: string,
	description?: string
): Subtask {
	return {
		...sub,
		title: title ?? sub.title,
		description: description ?? sub.description,
		where: where ?? sub.where,
		evidence,
		status: status ?? sub.status,
	};
}

/** Correct mis-filed Where/evidence/status after the model responds. */
export function alignSubtaskToScenario(
	sub: Subtask,
	verified: VerifiedPath[]
): Subtask {
	const scenario = detectScenario(sub.title, sub.description, sub.evidence, sub.where);
	const ticketsCtrl = formatWhere(findPath(verified, /tickets\/controller\.ts$/i));
	const flowCtrl = formatWhere(findPath(verified, /flow\/controller\.ts$/i));
	const helper = formatWhere(findPath(verified, /ncotAssignment\.ts$/i));
	const seed = formatWhere(findPath(verified, /markNewClientLaunchNcot/i));
	const createModal = formatWhere(findPath(verified, /CreateFlowOptionModal/i));
	const updateModal = formatWhere(findPath(verified, /UpdateFlowOptionModal/i));
	const slice = formatWhere(findPath(verified, /updateFlowOptionSlice/i));
	const flowType = formatWhere(findPath(verified, /flowType\.ts$/i));

	switch (scenario) {
		case 'create_intake':
			return withWhere(
				sub,
				ticketsCtrl,
				'assignNcot in oyster/src/tickets/controller.ts (create/intake path)',
				'completed',
				/ncotAssignment|isNewClientLaunch/i.test(sub.title)
					? 'Implement NCOT team assignment on ticket creation'
					: undefined,
				'When tickets are created via existing NCOT intake, assignNcot sets the NCOT team fields.'
			);
		case 'menu_ncl':
			return withWhere(
				sub,
				ticketsCtrl,
				'selectFlowOption + shouldForceNcot (helper in ncotAssignment.ts); runtime menu path — not the Mongo seed script',
				'completed',
				'Implement NCOT assignment for New Client Launch menu selection',
				'When the user selects New Client Launch, selectFlowOption uses shouldForceNcot to assign the NCOT team.'
			);
		case 'consistent_tag':
			return withWhere(
				sub,
				helper ?? ticketsCtrl,
				'buildNcotAssignmentUpdate / assignNcot sets isNclt + hdTeam: NCOT (implementation, not tests)',
				'completed',
				'Ensure consistent NCOT tagging fields on assigned tickets',
				'Prod tagging is isNclt + hdTeam:NCOT via buildNcotAssignmentUpdate applied by assignNcot. Tests only verify the helper.'
			);
		case 'persist_flow':
			return withWhere(
				sub,
				flowCtrl,
				'createFlowOption / update persists forceNcot + bay on flow options',
				flowCtrl ? 'completed' : sub.status,
				'Persist Force NCOT (forceNcot/bay) on flow options',
				'Flow option API must store forceNcot and bay so New Client Launch / Force NCOT options stay assignable.'
			);
		case 'force_ncot_ui': {
			const where =
				(/UpdateFlowOptionModal/i.test(sub.title + sub.where)
					? updateModal
					: createModal) ??
				updateModal ??
				createModal ??
				slice ??
				flowType;
			const extras = [slice, flowType].filter(Boolean).join(', ');
			return withWhere(
				sub,
				where,
				`Force NCOT control in flowchart create/update modals${extras ? ` (also ${extras})` : ''}`,
				'completed',
				/Create flow option for New Client Launch/i.test(sub.title)
					? 'Add Force NCOT control to CreateFlowOptionModal'
					: /Update flow option modal for NCOT/i.test(sub.title)
						? 'Add Force NCOT control to UpdateFlowOptionModal'
						: sub.title,
				'Expose Force NCOT on generic create/update flow-option modals. The New Client Launch menu item already exists in Mongo.'
			);
		}
		case 'ops_seed':
			return withWhere(
				sub,
				seed,
				'markNewClientLaunchNcot stamps forceNcot + bay:NCOT on existing flowOptionBases; run per env',
				'partial',
				'Ops: mark existing New Client Launch flow option Force NCOT in Mongo',
				'Updates the existing menu option document — does not create a new flow option. Script must still be run in each environment.'
			);
		default:
			// If model pointed create/menu work at seed or tests, pull back to controller
			if (
				/scripts\/|markNewClientLaunch|\.test\.|\.spec\./i.test(sub.where) &&
				/(assign|NCOT|New Client Launch|tag)/i.test(sub.title)
			) {
				if (/new client launch/i.test(sub.title) && ticketsCtrl) {
					return withWhere(
						sub,
						ticketsCtrl,
						'selectFlowOption + shouldForceNcot (helper in ncotAssignment.ts); runtime menu path — not the Mongo seed script',
						'completed',
						'Implement NCOT assignment for New Client Launch menu selection',
						'When the user selects New Client Launch, selectFlowOption uses shouldForceNcot to assign the NCOT team.'
					);
				}
				if (/tag/i.test(sub.title) && (helper || ticketsCtrl)) {
					return withWhere(
						sub,
						helper ?? ticketsCtrl,
						'buildNcotAssignmentUpdate / assignNcot sets isNclt + hdTeam: NCOT (implementation, not tests)',
						'completed'
					);
				}
				if (ticketsCtrl) {
					return withWhere(
						sub,
						ticketsCtrl,
						'assignNcot in oyster/src/tickets/controller.ts',
						'completed'
					);
				}
			}
			return sub;
	}
}

/** Oracle New SC card onboarding day-count tickets (e.g. OR-497). */
export function ticketNeedsOracleDayCountMap(ticket: TicketContext): boolean {
	const text = `${ticket.summary}\n${ticket.description}`;
	return (
		/onboarding\s+day\s+count/i.test(text) ||
		(/day\s+count/i.test(text) && /new\s*sc|oracle\s*card/i.test(text))
	);
}

export function buildOracleDayCountGuide(
	ticket: TicketContext,
	verified: VerifiedPath[]
): string {
	if (!ticketNeedsOracleDayCountMap(ticket)) {
		return '';
	}
	const card = formatWhere(
		findPath(verified, /new-sc.*\/Card\.jsx$/i) ||
			findPath(verified, /\/Card\.jsx$/i)
	);
	const info = formatWhere(findPath(verified, /NewScCardInfoContainer/i));
	const service = formatWhere(
		findPath(verified, /(?:^|\/)new-sc-service\.js$/i)
	);
	const reporting = formatWhere(findPath(verified, /reporting-new-sc-service/i));
	const badSeed = formatWhere(findPath(verified, /seed-tasks-team-roster/i));

	return [
		'ORACLE NEW-SC DAY COUNT MAP (mandatory; do not invent alternate Wheres):',
		card
			? `- UI display of onboarding day count: Where=${card}${info ? ` (supporting: ${info})` : ''}. Not NewScCardsListPage alone.`
			: '- UI display: prefer oracle-frontend Card.jsx under new-sc-vetting-cards (or NewScCardInfoContainer).',
		service
			? `- Pipeline edge cases (hide/stop when archived/completed/paused): Where=${service}; Evidence=isActive / isPaused. NOT reporting-new-sc-service.js.`
			: '- Pipeline state: new-sc-service.js (isActive / isPaused), not reporting services.',
		'- Day count can be computed from createdAt in the UI/service — do NOT invent a Mongo seed subtask unless the ticket explicitly requires persisting a stored counter AND a related script exists.',
		reporting
			? `- REJECT as Where for this ticket: ${reporting} (weekly reporting counts, not card day-count UI).`
			: undefined,
		badSeed
			? `- REJECT as Where: ${badSeed} (Tasks page roster seed — unrelated to New SC cards / OR day count).`
			: undefined,
		'- Remote branches that only have name + daysDiff>=121 aging are NOT this feature. Status=incomplete unless code/snippets show an onboarding day count (not merely Cards/scCards/Team symbols).',
		'- ticketCommits empty for this key ⇒ do not mark completed from history adjacency.',
	]
		.filter(Boolean)
		.join('\n');
}

/** Rewrite OR-497-style mis-files onto Card.jsx / new-sc-service; kill bogus seed. */
export function alignOracleDayCountSubtask(
	sub: Subtask,
	verified: VerifiedPath[]
): Subtask | null {
	const card =
		findPath(verified, /new-sc.*\/Card\.jsx$/i) ||
		findPath(verified, /\/Card\.jsx$/i);
	const info = findPath(verified, /NewScCardInfoContainer/i);
	const service = findPath(verified, /(?:^|\/)new-sc-service\.js$/i);
	const titleDesc = `${sub.title}\n${sub.description}`;

	// Drop unrelated seed/roster scripts entirely
	if (
		/seed-tasks-team-roster|seed.*roster|Mongo Update Script|seed.*(day count|onboarding)/i.test(
			`${sub.title}\n${sub.where}`
		)
	) {
		return null;
	}

	// Reject reporting service for any day-count job
	if (/reporting-new-sc-service/i.test(sub.where)) {
		const isUi = /UI|display|indicator|badge|card/i.test(titleDesc);
		const where = isUi
			? formatWhere(card ?? info)
			: formatWhere(service ?? card);
		return {
			...sub,
			where: where ?? sub.where,
			status: 'incomplete',
			evidence:
				'No onboarding day-count implementation found — reporting-new-sc-service.js is weekly reporting, not card UI',
		};
	}

	if (/UI|display|indicator|badge|card/i.test(titleDesc) && card) {
		return {
			...sub,
			title: /day count/i.test(sub.title)
				? sub.title
				: 'Display onboarding day count on New SC card',
			where: formatWhere(card)!,
			status: 'incomplete',
			evidence:
				'Target Card.jsx for visible day count — not implemented unless snippets show onboarding day count (daysDiff>=121 aging alone is insufficient)',
		};
	}

	if (
		/edge|archiv|complet|paused|pipeline|hide|stop/i.test(titleDesc) &&
		service
	) {
		return {
			...sub,
			where: formatWhere(service)!,
			status: 'incomplete',
			evidence:
				'Pipeline visibility via isActive/isPaused in new-sc-service.js — confirm day-count hide logic is actually present',
		};
	}

	if (/track|count|day/i.test(titleDesc) && (card || service)) {
		return {
			...sub,
			where: formatWhere(card ?? service)!,
			status: 'incomplete',
			evidence:
				'Compute/display day count from createdAt (or dedicated field) — file adjacency to Cards/scCards is not completion',
		};
	}

	return {
		...sub,
		status:
			sub.status === 'completed' || sub.status === 'partial'
				? 'incomplete'
				: sub.status,
	};
}

export function ticketNeedsCopilotWeeklyMap(ticket: TicketContext): boolean {
	const text = `${ticket.summary}\n${ticket.description}`;
	return (
		/copilot weekly/i.test(text) ||
		(/requiredTags|optionalTags|subtag/i.test(text) && /copilot|companion/i.test(text))
	);
}

export function ticketNeedsTimeLoggedMap(ticket: TicketContext): boolean {
	const text = `${ticket.summary}\n${ticket.description}`;
	return /time logged|ticket time field|timeLogged/i.test(text);
}

export function ticketNeedsHtmlSanitizeMap(ticket: TicketContext): boolean {
	const text = `${ticket.summary}\n${ticket.description}`;
	return /raw html|unrendered|plain text/i.test(text);
}

export function buildExtraTicketGuides(
	ticket: TicketContext,
	verified: VerifiedPath[]
): string {
	const lines: string[] = [];
	if (ticketNeedsCopilotWeeklyMap(ticket)) {
		const api =
			formatWhere(findPath(verified, /api\/routes\.ts$/i)) ||
			formatWhere(findPath(verified, /api\/controller\.ts$/i));
		const job = formatWhere(findPath(verified, /generate-copilot-weekly-report/i));
		lines.push(
			'COPILOT WEEKLY REPORT MAP:',
			api
				? `- Oyster tag-count API (requiredTags AND optionalTags): Where=${api}`
				: '- Oyster: api/routes.ts + api/controller.ts getOracleTicketTagCounts',
			job
				? `- Oracle weekly job sending requiredTags/optionalTags: Where=${job}`
				: '- Oracle: generate-copilot-weekly-report.job.js',
			'- REJECT unrelated CSV/cancellation scripts and NCOT/card files.'
		);
	}
	if (ticketNeedsTimeLoggedMap(ticket)) {
		const hd = formatWhere(findPath(verified, /reporting-hd-service/i));
		const fmt = formatWhere(findPath(verified, /format-duration/i));
		lines.push('TICKET TIME LOGGED MAP:');
		lines.push(
			hd
				? `- HD weekly time aggregation: Where=${hd}; Evidence=timeLogged / buildTimeLoggedSummary`
				: '- oracle-backend reporting-hd-service.js'
		);
		if (fmt) {
			lines.push(`- Duration formatting: ${fmt}`);
		}
		lines.push(
			'- Prefer reporting-hd-service over generic reporting-routes / reporting-validation.'
		);
	}
	if (ticketNeedsHtmlSanitizeMap(ticket)) {
		const bot = formatWhere(findPath(verified, /BotMessage/i));
		const user = formatWhere(findPath(verified, /UserMessage/i));
		const preview = formatWhere(findPath(verified, /TicketFullPreview/i));
		lines.push(
			'RAW HTML / PLAIN TEXT RENDER MAP:',
			`- Pearl ticket body render/sanitize: Where=${[bot, user, preview].filter(Boolean).join(' | ') || 'BotMessage / UserMessage / TicketFullPreview'}`,
			'- REJECT oyster tickets/controller.ts unless it is clearly the HTML encode source — UI display bugs belong in Pearl components.'
		);
	}
	return lines.filter(Boolean).join('\n');
}

export function alignGenericTicketSubtask(
	sub: Subtask,
	ticket: TicketContext,
	verified: VerifiedPath[]
): Subtask | null {
	if (ticketNeedsCopilotWeeklyMap(ticket)) {
		if (/reportCancellationEmailsCsv|ncotAssignment|Card\.jsx/i.test(sub.where)) {
			const api =
				formatWhere(findPath(verified, /api\/routes\.ts$/i)) ||
				formatWhere(findPath(verified, /api\/controller\.ts$/i));
			const job = formatWhere(findPath(verified, /generate-copilot-weekly-report/i));
			const preferJob = /oracle|email|report|job|re-run/i.test(sub.title);
			return {
				...sub,
				where: (preferJob ? job : api) ?? job ?? api ?? sub.where,
				status:
					sub.status === 'incomplete' ? 'partial' : sub.status,
				evidence:
					'requiredTags/optionalTags filter for Copilot|Companion + subtag',
			};
		}
		if (
			/tickets\/controller\.ts/i.test(sub.where) &&
			!/tag|requiredTags|optionalTags/i.test(sub.title + sub.evidence)
		) {
			const api = formatWhere(findPath(verified, /api\/routes\.ts$/i));
			if (api) {
				return { ...sub, where: api };
			}
		}
	}

	if (ticketNeedsTimeLoggedMap(ticket)) {
		if (/reporting-validation|reporting-new-sc|Card\.jsx|ncot/i.test(sub.where)) {
			const hd = formatWhere(findPath(verified, /reporting-hd-service/i));
			if (hd) {
				return {
					...sub,
					where: hd,
					evidence: 'timeLogged / buildTimeLoggedSummary in reporting-hd-service',
				};
			}
		}
		if (
			/reporting-routes|WeeklyStatsPage|tickets\/controller/i.test(sub.where) &&
			/time|logged|HD|stats/i.test(sub.title)
		) {
			const hd = formatWhere(findPath(verified, /reporting-hd-service/i));
			if (hd) {
				return {
					...sub,
					where: hd,
					status: sub.status === 'incomplete' ? 'partial' : sub.status,
					evidence: 'timeLogged in reporting-hd-service.js',
				};
			}
		}
	}

	if (ticketNeedsHtmlSanitizeMap(ticket)) {
		const pearl =
			formatWhere(findPath(verified, /BotMessage/i)) ||
			formatWhere(findPath(verified, /UserMessage/i)) ||
			formatWhere(findPath(verified, /TicketFullPreview/i)) ||
			formatWhere(findPath(verified, /selectedTicket/i));
		const jiraDoneish =
			/ready for release|done|closed|resolved|complete/i.test(
				ticket.status ?? ''
			);
		// Still In Dev ⇒ do not declare completed (stripHtml helpers may exist without fixing Admin body)
		const status = jiraDoneish ? sub.status : 'incomplete';
		if (
			/tickets\/controller\.ts|ncotAssignment|oracle/i.test(sub.where) &&
			pearl
		) {
			return {
				...sub,
				where: pearl,
				status,
				evidence:
					'Admin ticket body render — Pearl stripHtml / message components (not oyster tickets controller)',
			};
		}
		if (/pearl|Message|TicketFullPreview|selectedTicket/i.test(sub.where)) {
			return {
				...sub,
				status,
				evidence: jiraDoneish
					? sub.evidence
					: `${sub.evidence} — keep incomplete until Admin raw-HTML body is verified fixed`,
			};
		}
	}

	return sub;
}

/** Drop duplicate ops/seed rows when another subtask already owns that Where. */
export function dedupeScenarioSubtasks(subtasks: Subtask[]): Subtask[] {
	const seenWhere = new Set<string>();
	const out: Subtask[] = [];
	for (const s of subtasks) {
		const key = s.where.toLowerCase();
		if (seenWhere.has(key) && /markNewClientLaunchNcot|scripts\//i.test(s.where)) {
			continue;
		}
		// Prefer a single ops_seed for the seed path
		if (
			/markNewClientLaunchNcot/i.test(s.where) &&
			[...out].some((o) => /markNewClientLaunchNcot/i.test(o.where))
		) {
			continue;
		}
		seenWhere.add(key);
		out.push(s);
	}
	return out;
}
