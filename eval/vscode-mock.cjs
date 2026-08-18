/**
 * Install a minimal vscode stub before any TaskSimply src import.
 * Points workspaceFolders at EASSIST_ROOT (default C:/Users/USER/eassist).
 */
const Module = require('module');
const path = require('path');

const root =
	process.env.EASSIST_ROOT ||
	path.resolve('C:/Users/USER/eassist');

const vscode = {
	workspace: {
		workspaceFolders: [
			{
				uri: { fsPath: root, scheme: 'file', path: root },
				name: 'eassist',
				index: 0,
			},
		],
		getConfiguration: () => ({
			get: (_key, defaultValue) => defaultValue,
		}),
		onDidChangeConfiguration: () => ({ dispose() {} }),
		onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
	},
	Uri: {
		file: (p) => ({ fsPath: p, scheme: 'file', path: p }),
		parse: (p) => ({ fsPath: p, scheme: 'file', path: p }),
	},
	window: {
		showInformationMessage: async () => undefined,
		showErrorMessage: async () => undefined,
		showWarningMessage: async () => undefined,
		createStatusBarItem: () => ({
			show() {},
			hide() {},
			dispose() {},
			text: '',
			command: undefined,
		}),
		createOutputChannel: () => ({
			appendLine() {},
			show() {},
			dispose() {},
		}),
	},
	commands: {
		registerCommand: () => ({ dispose() {} }),
		executeCommand: async () => undefined,
	},
	StatusBarAlignment: { Left: 1, Right: 2 },
	ViewColumn: { One: 1, Beside: -2 },
	ExtensionMode: { Production: 1, Development: 2, Test: 3 },
	EventEmitter: class {
		event() {
			return () => {};
		}
		fire() {}
		dispose() {}
	},
};

const original = Module.prototype.require;
Module.prototype.require = function (id) {
	if (id === 'vscode') {
		return vscode;
	}
	return original.apply(this, arguments);
};

module.exports = { root, vscode };
