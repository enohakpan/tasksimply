import * as assert from 'assert';
import { formatForJira, formatSubtask, formatSubtaskDescription, formatSubtaskTitle } from '../format';
import { extractJiraKey } from '../jira';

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
});
