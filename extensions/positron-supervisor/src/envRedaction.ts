/*---------------------------------------------------------------------------------------------
 *  Copyright (C) 2026 Posit Software, PBC. All rights reserved.
 *  Licensed under the Elastic License 2.0. See LICENSE.txt for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Hides secrets in a kernel's environment and command line before they are
 * logged or shown, e.g. after a startup failure. The output is meant to be
 * pasted into issues.
 *
 * A kernel inherits the user's whole environment, which can hold credentials
 * under any name and in any format, so environment values are hidden unless
 * the variable is on a list of names known to be safe and useful for
 * debugging (PATH, R_HOME, PYTHONPATH, ...). Names are always kept: they are
 * what you debug with ("was R_LIBS_USER set?"). Kallichore follows the same
 * rule and logs only variable names (posit-dev/kallichore#91).
 *
 * Command lines have no names to go by, so they are redacted by the shape of
 * what they contain (URL passwords, `--token value`, `password=...`, ...),
 * which catches common cases only.
 *
 * This module must not import `vscode`; it is unit tested with Vitest.
 */

/**
 * The kernel environment variable that records the changes the interpreter
 * definition made to the kernel's environment, as JSON. Its values are other
 * variables' values, so it is redacted entry by entry.
 */
export const DEFINITION_ENV_RECORD_VAR = 'POSITRON_INTERPRETER_DEFINITION_ENV';

/**
 * Variables whose values are shown, by exact name (upper case). Prefixes are
 * avoided where a family holds credentials, e.g. `CONDA_CHANNELS` can embed a
 * token and `POSITRON_MCP_TOKEN` is one.
 */
const SAFE_NAMES = new Set([
	// System and shell
	'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'PWD', 'OLDPWD', 'SHLVL',
	'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LANGUAGE', 'TZ', 'TERM', 'COLORTERM',
	'HOSTTYPE', 'OSTYPE', 'MACHTYPE',
	// Windows
	'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES',
	'PROGRAMFILES(X86)', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT',
	'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'PROCESSOR_ARCHITECTURE',
	'NUMBER_OF_PROCESSORS', 'OS',
	// Dynamic linking
	'LD_LIBRARY_PATH', 'LD_PRELOAD', 'DYLD_LIBRARY_PATH',
	'DYLD_FALLBACK_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES',
	'DYLD_FRAMEWORK_PATH',
	// Certificates
	'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
	'NODE_EXTRA_CA_CERTS',
	// Python environments
	'VIRTUAL_ENV', 'VIRTUAL_ENV_PROMPT', 'PYENV_ROOT', 'PYENV_VERSION',
	'CONDA_PREFIX', 'CONDA_DEFAULT_ENV', 'CONDA_EXE', 'CONDA_PYTHON_EXE',
	'CONDA_SHLVL', 'CONDA_ROOT', 'MAMBA_ROOT_PREFIX', 'PIXI_PROJECT_ROOT',
	'UV_PYTHON', 'JUPYTER_PATH', 'JUPYTER_CONFIG_DIR', 'JUPYTER_DATA_DIR',
	'JUPYTER_RUNTIME_DIR', 'JUPYTER_PREFER_ENV_PATH', 'IPYTHONDIR',
	'MPLBACKEND', 'MPLCONFIGDIR',
	// R
	'RENV_PROJECT', 'RENV_PATHS_ROOT', 'RENV_PATHS_LIBRARY', 'RENV_PATHS_CACHE',
	// Other toolchains
	'JAVA_HOME', 'QUARTO_PATH', 'QUARTO_PYTHON', 'RETICULATE_PYTHON',
	'RETICULATE_PYTHON_ENV', 'RETICULATE_MINICONDA_PATH', 'SPARK_HOME',
	'HADOOP_HOME', 'NO_PROXY',
	// Positron
	'POSITRON', 'POSITRON_VERSION', 'POSITRON_LONG_VERSION', 'POSITRON_MODE',
]);

/**
 * Prefixes of variables whose values are shown. Each family is about the
 * runtime's own configuration. Names in these families that look sensitive
 * (see {@link isSensitiveName}) are still hidden.
 */
const SAFE_PREFIXES = [
	'LC_',
	'XDG_',
	'R_',
	'PYTHON',
];

/**
 * Words that mark a variable as sensitive wherever they appear in its name,
 * e.g. `GITHUBTOKEN` or `NPM_CONFIG__AUTHTOKEN`. Applied on top of the safe
 * list, as a guard against a secret in a safe family.
 */
const SENSITIVE_SUBSTRINGS = [
	'TOKEN',
	'SECRET',
	'PASSWORD',
	'PASSWD',
	'PASSPHRASE',
	'CREDENTIAL',
	'APIKEY',
	'PRIVATE',
	'COOKIE',
];

/**
 * Short words that mark a variable as sensitive only as a whole
 * `_`-separated part of its name. Matching them anywhere would catch
 * harmless names such as `PWD` or `KEYCHAIN_PATH`.
 */
const SENSITIVE_SEGMENTS = new Set([
	'KEY',
	'PASS',
	'PW',
	'PAT',
	'AUTH',
	'DSN',
]);

/**
 * Matches the user info in a URL: `scheme://user:password@` or
 * `scheme://token@`. It runs to the last `@` before the host, so a password
 * containing `@` is covered. The scheme is anchored and bounded so that a
 * long run of letters can't make the scan quadratic.
 */
const URL_USERINFO = /(?<![A-Za-z0-9+.-])([A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/)[^\s/?#]*@/g;

/** Matches a secret in a URL query string, e.g. `?token=...` or `&sig=...`. */
const QUERY_SECRET = /([?&](?:password|passwd|pwd|token|access_token|api[_-]?key|secret|client_secret|sig|signature|x-amz-signature|x-amz-credential|auth)=)[^&#\s]+/gi;

/**
 * Matches a secret in a `key=value;` connection string, e.g.
 * `Server=db;Password=...` or Azure's `AccountKey=...`.
 */
const CONNECTION_STRING_SECRET = /((?:^|;)\s*(?:password|pwd|accountkey|sharedaccesskey|sharedaccesssignature)\s*=)[^;]*/gi;

/**
 * Matches a command-line option that carries a secret and its value, e.g.
 * `--token abc`, `--api-key=abc`, or `--NotebookApp.token=abc`.
 */
const SECRET_OPTION = /(--?[A-Za-z0-9.-]*(?:token|password|passwd|secret|api-?key)[A-Za-z0-9.-]*)(=|\s+)(?!-)(?:'[^']*'|"[^"]*"|\S+)/gi;

/** Matches `NAME=value` where the name looks sensitive, e.g. in a script. */
const SECRET_ASSIGNMENT = /\b([A-Za-z_][A-Za-z0-9_]*)=('[^']*'|"[^"]*"|[^\s;&|]*)/g;

/** Matches an HTTP authorization credential, e.g. `Bearer abc`. */
const AUTH_HEADER = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]+/g;

/** Matches a PEM block, such as a private key or certificate. */
const PEM_BLOCK = /-----BEGIN [A-Za-z0-9 ]+-----[\s\S]*?(?:-----END [A-Za-z0-9 ]+-----|$)/g;

/** Matches a JSON Web Token (3 parts) or JSON Web Encryption (5 parts). */
const JWT = /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*){2,4}/g;

/**
 * Returns true if a variable's name suggests that its value is a secret.
 *
 * @param name The variable name.
 */
export function isSensitiveName(name: string): boolean {
	const upper = name.toUpperCase();
	if (SENSITIVE_SUBSTRINGS.some(word => upper.includes(word))) {
		return true;
	}
	// A part ending in KEY is a key of some kind (`ACCESSKEY`, `PRIVKEY`,
	// `SIGNINGKEY`), while one starting with it usually isn't (`KEYCHAIN_PATH`).
	return upper.split('_').some(segment => SENSITIVE_SEGMENTS.has(segment) || segment.endsWith('KEY'));
}

/**
 * Returns true if a variable's value can be shown: its name is on the safe
 * list and does not look sensitive. Names are compared ignoring case, since
 * Windows spells PATH as `Path`.
 *
 * @param name The variable name.
 */
export function isSafeName(name: string): boolean {
	if (isSensitiveName(name)) {
		return false;
	}
	const upper = name.toUpperCase();
	return SAFE_NAMES.has(upper) || SAFE_PREFIXES.some(prefix => upper.startsWith(prefix));
}

/**
 * Masks secrets that can be found by their shape in text with no variable
 * names to go by, such as a command line or a startup script. Catches common
 * cases only.
 *
 * @param text The text to redact.
 * @returns The text with secrets replaced.
 */
export function redactText(text: string): string {
	return text
		.replace(PEM_BLOCK, '<redacted PEM block>')
		.replace(JWT, '<redacted token>')
		.replace(URL_USERINFO, '$1***@')
		.replace(QUERY_SECRET, '$1***')
		.replace(CONNECTION_STRING_SECRET, '$1***')
		.replace(SECRET_OPTION, '$1$2***')
		.replace(SECRET_ASSIGNMENT, (match, name: string) => isSensitiveName(name) ? `${name}=***` : match)
		.replace(AUTH_HEADER, '$1 ***');
}

/** Shown in place of a value that is set but hidden. */
const SET_VALUE = '<set>';

/** Shown in place of an empty value, which is never a secret. */
const EMPTY_VALUE = '<empty>';

/**
 * Redacts the value of one environment variable: shown (with secrets of a
 * known shape masked) if the variable is on the safe list, hidden otherwise.
 *
 * @param name The variable name.
 * @param value The variable value.
 * @returns The value to show.
 */
export function redactEnvValue(name: string, value: string): string {
	if (value === '') {
		return EMPTY_VALUE;
	}
	if (name === DEFINITION_ENV_RECORD_VAR) {
		return redactDefinitionRecord(value);
	}
	if (!isSafeName(name)) {
		return SET_VALUE;
	}
	return redactText(value);
}

/**
 * Redacts every value in an environment.
 *
 * @param env The environment.
 * @returns A copy of the environment with values hidden or redacted.
 */
export function redactEnv(env: Record<string, string>): Record<string, string> {
	const result: Record<string, string> = {};
	for (const [name, value] of Object.entries(env)) {
		result[name] = redactEnvValue(name, value);
	}
	return result;
}

/**
 * Redacts the JSON record of interpreter definition changes, by applying the
 * redaction rules to each recorded variable under its own name.
 */
function redactDefinitionRecord(value: string): string {
	let record: unknown;
	try {
		record = JSON.parse(value);
	} catch {
		return SET_VALUE;
	}
	if (typeof record !== 'object' || record === null || Array.isArray(record)) {
		return SET_VALUE;
	}
	const redacted: Record<string, unknown> = {};
	for (const [name, mutation] of Object.entries(record)) {
		if (typeof mutation === 'object' && mutation !== null &&
			typeof (mutation as { value?: unknown }).value === 'string') {
			const mutationValue = (mutation as { value: string }).value;
			redacted[name] = { ...mutation, value: redactEnvValue(name, mutationValue) };
		} else {
			// Not the shape we write; don't guess what it holds.
			redacted[name] = SET_VALUE;
		}
	}
	return JSON.stringify(redacted);
}
