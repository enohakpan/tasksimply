import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

const SKIP_DIR = new Set([
	'node_modules',
	'.git',
	'dist',
	'out',
	'build',
	'.next',
	'coverage',
	'.turbo',
	'.cache',
	'vendor',
	'tmp',
	'temp',
]);

/**
 * Find git repo roots for the workspace.
 * Supports multi-root workspaces AND a parent folder that contains nested repos
 * (e.g. eassist/{oyster,pearl,opal,...}).
 */
export async function discoverWorkspaceGitRoots(
	maxDepth = 2,
	maxRepos = 20
): Promise<string[]> {
	const folders = vscode.workspace.workspaceFolders ?? [];
	const roots = new Set<string>();

	for (const folder of folders) {
		collectGitRoots(folder.uri.fsPath, 0, maxDepth, roots, maxRepos);
		if (roots.size >= maxRepos) {
			break;
		}
	}

	return [...roots];
}

function collectGitRoots(
	dir: string,
	depth: number,
	maxDepth: number,
	out: Set<string>,
	maxRepos: number
): void {
	if (out.size >= maxRepos) {
		return;
	}

	try {
		if (fs.existsSync(path.join(dir, '.git'))) {
			out.add(path.normalize(dir));
			return; // don't descend into a repo looking for nested repos
		}
	} catch {
		return;
	}

	if (depth >= maxDepth) {
		return;
	}

	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}

	for (const entry of entries) {
		if (out.size >= maxRepos) {
			return;
		}
		if (!entry.isDirectory()) {
			continue;
		}
		if (SKIP_DIR.has(entry.name) || entry.name.startsWith('.')) {
			continue;
		}
		collectGitRoots(path.join(dir, entry.name), depth + 1, maxDepth, out, maxRepos);
	}
}

export function labelForRoot(rootPath: string): string {
	return path.basename(rootPath);
}
