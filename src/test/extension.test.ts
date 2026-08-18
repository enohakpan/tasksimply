import * as assert from 'assert';
import { formatForJira, formatSubtask, formatSubtaskDescription, formatSubtaskTitle } from '../format';
import { extractJiraKey, looksLikeFreshTicketInput } from '../jira';
import {
	applySubtaskStatus,
	buildGreeting,
	buildTicketUrl,
	extractPrLinks,
	fallbackNarrative,
	formatCompletionReport,
	isWorkComplete,
} from '../report';
import type { AnalysisResult, Subtask } from '../types';

suite('TaskSimply helpers', () => {
	test('formatForJira shapes copy-paste output', () => {
		const text = formatForJira({
			ticketTitle: 'Integrate SentinelOne alerts into Pearl',
			subtasks: [
				{
					title: 'Add webhook auth + payload parsing in Oyster',
					description: 'Parse and authenticate inbound SentinelOne webhooks.',
					where: 'oyster: src/webhooks/sentinelOneAuth.ts',
					status: 'completed',
					evidence: 'oyster/src/webhooks/sentinelOneAuth.ts',
				},
				{
					title: 'Map threat payload to Pearl ticket fields',
					description: 'Map payload fields onto Pearl ticket create/update.',
					where: 'pearl: src/tickets/mapper.ts',
					status: 'incomplete',
					evidence: 'none found',
				},
			],
			coverage: { complete: 1, total: 2 },
		});

		assert.ok(text.includes('Ticket: Integrate SentinelOne alerts into Pearl'));
		assert.ok(text.includes('[COMPLETED]'));
		assert.ok(text.includes('[INCOMPLETE]'));
		assert.ok(text.includes('Where: oyster: src/webhooks/sentinelOneAuth.ts'));
		assert.ok(text.includes('Coverage: 1/2 complete'));
	});

	test('formatSubtaskTitle excludes status', () => {
		const text = formatSubtaskTitle({
			title: 'Create UI badge for day count display',
			description: 'Add a badge showing onboarding day count on SC Oracle cards.',
			where: 'oracle: src/components/NewScOracleCard.tsx',
			status: 'incomplete',
			evidence: 'none found',
		});
		assert.strictEqual(text, 'Create UI badge for day count display');
		assert.ok(!text.includes('INCOMPLETE'));
		assert.ok(!text.includes('['));
	});

	test('formatSubtaskDescription is separate from title', () => {
		const text = formatSubtaskDescription({
			title: 'Create UI badge for day count display',
			description: 'Add a badge showing onboarding day count on SC Oracle cards.',
			where: 'oracle: src/components/NewScOracleCard.tsx',
			status: 'incomplete',
			evidence: 'none found',
		});
		assert.ok(text.includes('Add a badge showing onboarding day count'));
		assert.ok(text.includes('Where: oracle:'));
		assert.ok(!text.includes('Create UI badge'));
		assert.ok(!text.includes('INCOMPLETE'));
	});

	test('formatSubtask copies a single full item', () => {
		const text = formatSubtask(
			{
				title: 'Create UI badge for day count display',
				description: 'Add a badge showing onboarding day count on SC Oracle cards.',
				where: 'oracle: src/components/NewScOracleCard.tsx',
				status: 'incomplete',
				evidence: 'none found',
			},
			1
		);
		assert.ok(text.includes('2. [INCOMPLETE] Create UI badge'));
		assert.ok(text.includes('Description:'));
		assert.ok(text.includes('Where: oracle:'));
	});

	test('extractJiraKey finds browse URLs and bare keys', () => {
		assert.strictEqual(
			extractJiraKey('https://eassist.atlassian.net/browse/ABC-42'),
			'ABC-42'
		);
		assert.strictEqual(extractJiraKey('Please look at PEARL-99 tomorrow'), 'PEARL-99');
	});

	test('looksLikeFreshTicketInput treats URLs and bare keys as new tickets', () => {
		assert.strictEqual(
			looksLikeFreshTicketInput('https://eassist.atlassian.net/browse/INT-2210'),
			true
		);
		assert.strictEqual(looksLikeFreshTicketInput('INT-2210'), true);
		assert.strictEqual(
			looksLikeFreshTicketInput('Subtask 2 is wrong — Force NCOT is in CreateFlowOptionModal'),
			false
		);
		assert.strictEqual(
			looksLikeFreshTicketInput(
				'INT-2210 is fine but subtask 3 should be completed — the seed is ops only'
			),
			false
		);
	});
});

function sampleSubtask(status: Subtask['status'], title = 'Set NCOT team on create'): Subtask {
	return {
		title,
		status,
		description: 'Assign incoming NCOT tickets to the NCOT team.',
		where: 'oyster: src/tickets/controller.ts',
		evidence: 'assignNcot',
	};
}

function sampleResult(statuses: Array<Subtask['status']>): AnalysisResult {
	const subtasks = statuses.map((status, i) =>
		sampleSubtask(status, i === 0 ? 'Set NCOT team on create' : 'Add Force NCOT option')
	);
	return {
		ticketTitle: 'NCOT Tag Automation',
		parentKey: 'INT-2210',
		ticketUrl: 'https://eassist.atlassian.net/browse/INT-2210',
		subtasks,
		coverage: {
			complete: subtasks.filter((s) => s.status === 'completed').length,
			total: subtasks.length,
		},
		report: {
			workTitle: 'NCOT Tag Automation',
			problemStatement:
				'The problem was basically that incoming NCOT tickets were not consistently categorized under the NCOT team.',
			changesSummary:
				'I updated it so that tickets from NCOT intake now get the team field set to NCOT automatically.',
			ticketUrl: 'https://eassist.atlassian.net/browse/INT-2210',
			ticketKey: 'INT-2210',
			prLinks: [
				{ repo: 'pearl', url: 'https://github.com/eAssist-IT/pearl/pull/507' },
				{ repo: 'oyster', url: 'https://github.com/eAssist-IT/oyster/pull/551' },
			],
			generatedAt: Date.now(),
		},
	};
}

suite('Status report', () => {
	test('Monday morning greeting includes weekend line', () => {
		const text = buildGreeting('Luke', new Date(2026, 7, 17, 9, 15, 0));
		assert.strictEqual(
			text,
			'Hello Luke, good morning and happy Monday. I hope you had a great weekend.'
		);
	});

	test('weekday afternoon greeting skips weekend line', () => {
		const text = buildGreeting('Luke', new Date(2026, 7, 18, 14, 0, 0));
		assert.strictEqual(text, 'Hello Luke, good afternoon and happy Tuesday.');
	});

	test('extracts PR links from structured fields and summary text', () => {
		const links = extractPrLinks([
			{
				label: 'pearl',
				available: true,
				summary: '',
				prUrl: 'https://github.com/eAssist-IT/pearl/pull/507',
				prTitle: 'NCOT tags',
			},
			{
				label: 'oyster',
				available: true,
				summary: 'URL: https://github.com/eAssist-IT/oyster/pull/551\nFiles: foo',
			},
		]);
		assert.deepStrictEqual(
			links.map((l) => l.url),
			[
				'https://github.com/eAssist-IT/pearl/pull/507',
				'https://github.com/eAssist-IT/oyster/pull/551',
			]
		);
	});

	test('buildTicketUrl prefers browse URL then base + key', () => {
		assert.strictEqual(
			buildTicketUrl(
				{ key: 'INT-2210', url: 'https://eassist.atlassian.net/browse/INT-2210' },
				'https://eassist.atlassian.net'
			),
			'https://eassist.atlassian.net/browse/INT-2210'
		);
		assert.strictEqual(
			buildTicketUrl({ key: 'INT-2210' }, 'https://eassist.atlassian.net/'),
			'https://eassist.atlassian.net/browse/INT-2210'
		);
	});

	test('complete findings produce the Luke-style completion email', () => {
		const result = sampleResult(['completed', 'completed']);
		const text = formatCompletionReport(result, 'Luke', new Date(2026, 7, 17, 9, 15, 0));
		assert.ok(text.startsWith('Hello Luke, good morning and happy Monday.'));
		assert.ok(text.includes('I have completed work and all tests on the NCOT Tag Automation'));
		assert.ok(text.includes('before it\'s ready for push'));
		assert.ok(text.includes('The problem was basically that incoming NCOT tickets'));
		assert.ok(text.includes('https://eassist.atlassian.net/browse/INT-2210'));
		assert.ok(text.includes('https://github.com/eAssist-IT/pearl/pull/507'));
		assert.ok(text.includes('https://github.com/eAssist-IT/oyster/pull/551'));
		assert.ok(text.includes("Please let me know if there's anything. Thank you"));
		assert.ok(!text.includes('Still open:'));
	});

	test('incomplete findings do not produce a status report', () => {
		const result = sampleResult(['completed', 'incomplete']);
		const text = formatCompletionReport(result, 'Luke', new Date(2026, 7, 18, 14, 0, 0));
		assert.strictEqual(text, '');
		assert.ok(!isWorkComplete(result));
	});

	test('manually completing the last subtask generates the report', () => {
		const result = sampleResult(['completed', 'incomplete']);
		result.report = undefined;
		applySubtaskStatus(result, 1, 'completed', 'Luke');
		assert.strictEqual(result.subtasks[1].status, 'completed');
		assert.strictEqual(result.subtasks[1].statusSource, 'user');
		assert.strictEqual(result.coverage.complete, 2);
		assert.ok(isWorkComplete(result));
		assert.ok(result.reportText?.includes('I have completed work and all tests'));
		assert.ok(!result.reportText?.includes('Still open:'));
	});

	test('marking a completed item incomplete hides the report', () => {
		const result = sampleResult(['completed', 'completed']);
		applySubtaskStatus(result, 1, 'incomplete', 'Luke');
		assert.strictEqual(result.subtasks[1].status, 'incomplete');
		assert.ok(!isWorkComplete(result));
		assert.strictEqual(result.reportText, undefined);
		assert.strictEqual(result.report, undefined);
	});

	test('fallback narrative stays first-person when the LLM is unavailable', () => {
		const narrative = fallbackNarrative(
			{
				summary: 'NCOT Tag Automation',
				description:
					'Incoming NCOT tickets were not tagged to the NCOT team. That caused reporting issues.',
				source: 'url',
				key: 'INT-2210',
			},
			[sampleSubtask('completed')]
		);
		assert.strictEqual(narrative.workTitle, 'NCOT Tag Automation');
		assert.ok(narrative.problemStatement.toLowerCase().includes('problem'));
		assert.ok(narrative.changesSummary.startsWith('I updated it so that'));
	});
});

