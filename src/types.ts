export type SubtaskStatus = 'completed' | 'partial' | 'incomplete';

export interface TicketContext {
	key?: string;
	summary: string;
	description: string;
	source: 'url' | 'paste' | 'mixed';
	url?: string;
	status?: string;
	issueType?: string;
	jiraFetched?: boolean;
}

export interface RepoChangeSummary {
	label: string;
	rootPath: string;
	branch: string;
	baseBranch: string;
	status: string;
	changedFiles: string[];
	diffSummary: string;
	commits: string[];
	error?: string;
}

export interface GithubChangeSummary {
	label: string;
	available: boolean;
	summary: string;
	error?: string;
	prUrl?: string;
	prTitle?: string;
}

export interface TicketCommitHit {
	repo: string;
	commits: string[];
	files: string[];
}

export interface FileSnippet {
	repo: string;
	relativePath: string;
	snippet: string;
	anchorLine?: number;
}

export interface SymbolHit {
	repo: string;
	relativePath: string;
	symbol: string;
	line: number;
	lineText: string;
	kind?: 'definition' | 'call' | 'other';
}

export interface EvidenceBundle {
	local: RepoChangeSummary[];
	github: GithubChangeSummary[];
	repoHints?: Array<{
		repo: string;
		relativePath: string;
		score: number;
		matchedOn: string;
	}>;
	ticketCommits?: TicketCommitHit[];
	fileSnippets?: FileSnippet[];
	symbolHits?: SymbolHit[];
}

export interface Subtask {
	title: string;
	status: SubtaskStatus;
	description: string;
	where: string;
	evidence: string;
	/** Set after this subtask is created in Jira */
	jiraKey?: string;
	jiraUrl?: string;
	/** Present when the user overrode the agent score in the sidebar. */
	statusSource?: 'agent' | 'user';
}

export interface PullRequestLink {
	repo: string;
	url: string;
	title?: string;
}

export interface CompletionReport {
	workTitle: string;
	problemStatement: string;
	changesSummary: string;
	ticketUrl?: string;
	ticketKey?: string;
	prLinks: PullRequestLink[];
	generatedAt: number;
}

export interface AnalysisCorrection {
	message: string;
	previous: AnalysisResult;
}

export interface AnalysisResult {
	ticketTitle: string;
	/** Parent Jira issue key used for creating subtasks */
	parentKey?: string;
	ticketUrl?: string;
	subtasks: Subtask[];
	coverage: {
		complete: number;
		total: number;
	};
	notes?: string;
	report?: CompletionReport;
	/** Ready-to-copy standup email; only set when every subtask is completed. */
	reportText?: string;
}

export interface TaskSimplyConfig {
	openaiApiKey: string;
	openaiModel: string;
	jiraBaseUrl: string;
	jiraEmail: string;
	jiraApiToken: string;
	gitBaseBranch: string;
	enableGithubScan: boolean;
	/** Manager/reviewer name used in the status report greeting. */
	reportReviewerName: string;
}
