import type { EvidenceBundle, TicketContext } from './types';

/** Multi-word / distinctive anchors that prove THIS ticket’s feature exists in code. */
export function featureProofAnchors(ticket: TicketContext): string[] {
	const raw = `${ticket.summary}\n${ticket.description}`;
	const anchors = new Set<string>();

	const add = (s: string) => {
		const t = s.trim();
		if (t.length >= 4) {
			anchors.add(t.toLowerCase());
		}
	};

	if (/onboarding\s+day\s+count/i.test(raw)) {
		add('onboarding day count');
		add('onboardingDayCount');
		add('daysInOnboarding');
		add('days_in_onboarding');
		add('onboardingDays');
		add('onboarding days');
	}
	// Avoid bare "dayCount" — it false-matches YesterdayCount / *Count identifiers.

	if (/\bforce\s*ncot\b/i.test(raw) || /\bncot\b/i.test(raw)) {
		add('forceNcot');
		add('assignNcot');
		add('shouldForceNcot');
		add('buildNcotAssignmentUpdate');
		add('isNclt');
	}
	if (/new client launch/i.test(raw)) {
		add('isNewClientLaunchMessage');
		add('New Client Launch');
		add('markNewClientLaunchNcot');
	}

	if (/requiredTags|optionalTags|copilot weekly|subtag/i.test(raw)) {
		add('requiredTags');
		add('optionalTags');
		add('getOracleTicketTagCounts');
	}

	if (/time logged|ticket time|timeLogged|time-stats/i.test(raw)) {
		add('timeLogged');
		add('buildTimeLoggedSummary');
		add('timeLoggedMinutes');
		add('format-duration');
	}

	if (/raw html|unrendered|plain text|sanitize|stripHtml/i.test(raw)) {
		add('stripHtml');
		add('dangerouslySetInnerHTML');
		add('DOMPurify');
		add('html-react-parser');
	}

	// Quoted phrases from the ticket
	const quoted = raw.match(/["'“]([^"'”]{4,80})["'”]/g) ?? [];
	for (const q of quoted) {
		add(q.replace(/^["'“]|["'”]$/g, ''));
	}

	return [...anchors];
}

function evidenceBlob(evidence: EvidenceBundle): string {
	const parts: string[] = [];
	for (const s of evidence.fileSnippets ?? []) {
		parts.push(s.snippet);
	}
	for (const h of evidence.symbolHits ?? []) {
		parts.push(`${h.symbol} ${h.lineText} ${h.relativePath}`);
	}
	for (const hint of evidence.repoHints ?? []) {
		parts.push(`${hint.relativePath} ${hint.matchedOn}`);
	}
	for (const local of evidence.local ?? []) {
		parts.push(...(local.changedFiles ?? []));
	}
	return parts.join('\n').toLowerCase();
}

function blobHasAnchor(blob: string, anchor: string): boolean {
	const a = anchor.toLowerCase();
	if (a.includes(' ') || a.includes('_') || a.includes('-')) {
		return blob.includes(a);
	}
	// Identifier: require non-alnum boundaries so dayCount ∉ YesterdayCount
	const escaped = a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(blob);
}

/** True when commits mention the Jira key (strongest historical proof). */
export function hasTicketKeyCommits(evidence: EvidenceBundle): boolean {
	return (evidence.ticketCommits ?? []).some((h) => h.commits.length > 0);
}

/**
 * True when code/snippets mention distinctive ticket feature anchors.
 * File adjacency (Cards, Team, Count) alone is NOT enough.
 */
export function hasFeatureImplementationProof(
	ticket: TicketContext,
	evidence: EvidenceBundle
): boolean {
	if (hasTicketKeyCommits(evidence)) {
		return true;
	}
	const anchors = featureProofAnchors(ticket);
	if (anchors.length === 0) {
		return false;
	}
	const blob = evidenceBlob(evidence);
	return anchors.some((a) => blobHasAnchor(blob, a));
}

/** Aging flags like daysDiff >= 121 are NOT onboarding day-count UI. */
export function looksLikeFalseDayCountProof(evidence: EvidenceBundle): boolean {
	const blob = evidenceBlob(evidence);
	const hasAgingOnly =
		/daysdiff\s*>=\s*121|daysdiff\s*>\s*120/i.test(blob) &&
		!/onboardingdaycount|daysinonboarding|onboarding day count|daycount/i.test(blob);
	const hasReportingOnly =
		/newscsinstalledyesterdaycount|completed vetting|weekly reporting/i.test(blob) &&
		!/onboardingdaycount|daysinonboarding|onboarding day count/i.test(blob);
	return hasAgingOnly || hasReportingOnly;
}
