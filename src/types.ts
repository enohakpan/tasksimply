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
}

export interface AnalysisResult {
	ticketTitle: string;
	/** Parent Jira issue key used for creating subtasks */
	parentKey?: string;
	subtasks: Subtask[];
	coverage: {
		complete: number;
		total: number;
	};
	notes?: string;
}

export interface TaskSimplyConfig {
	openaiApiKey: string;
	openaiModel: string;
	jiraBaseUrl: string;
	jiraEmail: string;
	jiraApiToken: string;
	gitBaseBranch: string;
	enableGithubScan: boolean;
}
