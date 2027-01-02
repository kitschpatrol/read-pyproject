/* eslint-disable capitalized-comments */

import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parsePyproject, PyprojectError, readPyproject, setLogger } from '../src'
import { correctSpdx, normalizePep503Name } from '../src/normalize'
import { createBuildSystemSchema } from '../src/schema/build-system'
import { createProjectSchema } from '../src/schema/project'
import { createPyprojectSchema } from '../src/schema/pyproject'

const fixturesDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')

/** Collect warnings instead of logging them. */
function collectWarnings(): string[] {
	const warnings: string[] = []
	const ignore = vi.fn<() => void>()
	setLogger({
		debug: ignore,
		error: ignore,
		info: ignore,
		warn(message: string) {
			warnings.push(message)
		},
	})
	return warnings
}

afterEach(() => {
	setLogger()
})

// ---------------------------------------------------------------------------
// File reading
// ---------------------------------------------------------------------------

describe('file reading', () => {
	it('reads from a direct file path', async () => {
		const files = await fs.readdir(fixturesDirectory)
		const first = files.find((f) => f.endsWith('.toml'))!
		const result = await readPyproject(path.join(fixturesDirectory, first))
		expect(result).toBeDefined()
	})

	it('reads from a directory path (appends pyproject.toml)', async () => {
		const temporaryDirectory = path.join(fixturesDirectory, '__tmp_dir_test__')
		await fs.mkdir(temporaryDirectory, { recursive: true })
		await fs.writeFile(
			path.join(temporaryDirectory, 'pyproject.toml'),
			'[project]\nname = "test-pkg"\n',
		)
		try {
			const result = await readPyproject(temporaryDirectory)
			expect(result.project?.name).toBe('test-pkg')
		} finally {
			await fs.rm(temporaryDirectory, { recursive: true })
		}
	})

	it('throws PyprojectError for missing file', async () => {
		await expect(readPyproject('/nonexistent/pyproject.toml')).rejects.toThrow(PyprojectError)
	})

	it('throws PyprojectError for invalid TOML', async () => {
		const temporaryDirectory = path.join(fixturesDirectory, '__tmp_invalid_toml__')
		await fs.mkdir(temporaryDirectory, { recursive: true })
		await fs.writeFile(path.join(temporaryDirectory, 'pyproject.toml'), '[invalid\nbroken toml =')
		try {
			await expect(readPyproject(temporaryDirectory)).rejects.toThrow(PyprojectError)
		} finally {
			await fs.rm(temporaryDirectory, { recursive: true })
		}
	})
})

// ---------------------------------------------------------------------------
// parsePyproject (string input)
// ---------------------------------------------------------------------------

describe('parsePyproject', () => {
	it('parses a valid TOML string', () => {
		const result = parsePyproject('[project]\nname = "test-pkg"\nversion = "1.0.0"\n')
		expect(result.project?.name).toBe('test-pkg')
		expect(result.project?.version).toBe('1.0.0')
	})

	it('returns camelCase keys by default', () => {
		const result = parsePyproject(
			'[build-system]\nbuild-backend = "setuptools.build_meta"\nrequires = ["setuptools"]\n',
		)
		expect(result.buildSystem?.buildBackend).toBe('setuptools.build_meta')
	})

	it('returns raw keys when camelCase is false', () => {
		const result = parsePyproject(
			'[build-system]\nbuild-backend = "setuptools.build_meta"\nrequires = ["setuptools"]\n',
			{ camelCase: false },
		)
		expect(result['build-system']?.['build-backend']).toBe('setuptools.build_meta')
	})

	it('throws PyprojectError for invalid TOML', () => {
		expect(() => parsePyproject('[invalid\nbroken toml =')).toThrow(PyprojectError)
	})

	it('throws PyprojectError with unknownKeyPolicy error', () => {
		expect(() =>
			parsePyproject('[project]\nname = "test"\nunknown-key = "value"\n', {
				unknownKeyPolicy: 'error',
			}),
		).toThrow(PyprojectError)
	})

	it('parses an empty TOML string', () => {
		const result = parsePyproject('')
		expect(result).toEqual({})
	})
})

// ---------------------------------------------------------------------------
// PEP 503 name normalization
// ---------------------------------------------------------------------------

describe('PEP 503 name normalization', () => {
	it('normalizes mixed separators', () => {
		expect(normalizePep503Name('My.Package_Name')).toBe('my-package-name')
	})

	it('collapses repeated separators', () => {
		expect(normalizePep503Name('UPPER---case')).toBe('upper-case')
	})

	it('preserves rawName on project', () => {
		const schema = createProjectSchema('passthrough')
		const result = schema.parse({ name: 'My.Package_Name' })
		expect(result.name).toBe('my-package-name')
		expect(result.rawName).toBe('My.Package_Name')
	})
})

// ---------------------------------------------------------------------------
// Readme normalization
// ---------------------------------------------------------------------------

describe('readme normalization', () => {
	it('keeps string "README.md" as a string', () => {
		const schema = createProjectSchema('passthrough')
		const result = schema.parse({ name: 'test', readme: 'README.md' })
		expect(result.readme).toBe('README.md')
	})

	it('keeps string "README.rst" as a string', () => {
		const schema = createProjectSchema('passthrough')
		const result = schema.parse({ name: 'test', readme: 'README.rst' })
		expect(result.readme).toBe('README.rst')
	})

	it('collapses table with file to a string', () => {
		const schema = createProjectSchema('passthrough')
		const result = schema.parse({
			name: 'test',
			readme: { 'content-type': 'text/markdown', file: 'README.md' },
		})
		expect(result.readme).toBe('README.md')
	})

	it('normalizes table with text and content-type to object', () => {
		const schema = createProjectSchema('passthrough')
		const result = schema.parse({
			name: 'test',
			readme: { 'content-type': 'text/plain', text: 'Hello world' },
		})
		expect(result.readme).toEqual({ contentType: 'text/plain', text: 'Hello world' })
	})

	it('normalizes table with text only (no content-type)', () => {
		const schema = createProjectSchema('passthrough')
		const result = schema.parse({
			name: 'test',
			readme: { text: 'Hello world' },
		})
		expect(result.readme).toEqual({ text: 'Hello world' })
	})
})

// ---------------------------------------------------------------------------
// License normalization & SPDX
// ---------------------------------------------------------------------------

describe('license normalization', () => {
	it('normalizes SPDX string "MIT" to {spdx: "MIT"}', () => {
		const schema = createProjectSchema('passthrough')
		const result = schema.parse({ license: 'MIT', name: 'test' })
		expect(result.license).toEqual({ spdx: 'MIT' })
	})

	it('normalizes table {file: "LICENSE"} as-is', () => {
		const schema = createProjectSchema('passthrough')
		const result = schema.parse({ license: { file: 'LICENSE' }, name: 'test' })
		expect(result.license).toEqual({ file: 'LICENSE' })
	})

	it('normalizes table {text: "..."} as-is', () => {
		const schema = createProjectSchema('passthrough')
		const result = schema.parse({ license: { text: 'MIT License...' }, name: 'test' })
		expect(result.license).toEqual({ text: 'MIT License...' })
	})

	it('passes through valid SPDX expressions', () => {
		expect(correctSpdx('GPL-3.0')).toBe('GPL-3.0')
	})

	it.each([
		['lgpl-2.1-or-later', 'LGPL-2.1-or-later'],
		['LGPL-2.1-OR-later', 'LGPL-2.1-or-later'],
		['mit OR apache-2.0', 'MIT OR Apache-2.0'],
		['(gpl-2.0+ and mit) or agpl-3.0-only', '(GPL-2.0+ and MIT) or AGPL-3.0-only'],
		['APACHE-2.0 WITH LLVM-EXCEPTION', 'Apache-2.0 WITH LLVM-exception'],
		['mit AND LicenseRef-mit-like', 'MIT AND LicenseRef-mit-like'],
		['mit OR Apache 2', 'MIT OR Apache-2.0'],
	])('reads the ids in %j in any case', (expression, expected) => {
		expect(correctSpdx(expression)).toBe(expected)
	})

	it('corrects misspelled SPDX with spdx-correct', () => {
		expect(correctSpdx('GPLv3')).toBe('GPL-3.0-or-later')
	})

	it.each([
		['MIT License', 'MIT'],
		['The MIT Licence', 'MIT'],
		['Apache License, Version 2.0', 'Apache-2.0'],
		['3-Clause BSD', 'BSD-3-Clause'],
		['GPL v2 or later', 'GPL-2.0-or-later'],
		['GPLv3 (or later)', 'GPL-3.0-or-later'],
		['GPL2+', 'GPL-2.0-or-later'],
		['GNU AGPLv3', 'AGPL-3.0-or-later'],
		['GNU/LGPLv3', 'LGPL-3.0-or-later'],
		['mit or isc', 'MIT OR ISC'],
		['libpng 2.0', 'libpng-2.0'],
		['Boost Software License 1.0', 'BSL-1.0'],
		['Eclipse Public License 1.0', 'EPL-1.0'],
		['GNU Affero General Public License v3', 'AGPL-3.0-or-later'],
		['GNU General Public License v3', 'GPL-3.0-or-later'],
		['GNU Lesser General Public License v2.1', 'LGPL-2.1-only'],
		['Mozilla Public License 2.0', 'MPL-2.0'],
		['New BSD License', 'BSD-3-Clause'],
		['Simplified BSD License', 'BSD-2-Clause'],
	])('corrects %j', (text, expected) => {
		expect(correctSpdx(text)).toBe(expected)
	})

	it.each([
		'UNLICENSED',
		'Limited license',
		'Simplified License',
		'MIT OR Proprietary',
		'MIT License with additional restrictions',
		'BSD License, GNU General Public License',
		'LGPLv3, GNU General Public License v3',
		'BSD/GNU',
		'BSD License 2.0',
		'GPLv3 only',
		'GPL-2+',
		'GNU GPL v2 or later',
		'GNU Library General Public License v2',
		'GNU 2.1 LGPL',
		'Eclipse Public License 2.0',
		'CDDL 1.0.1',
		// Business Source License, not the Boost Software License (BSL-1.0)
		'BSL-1.1',
		// "Similar to MIT"
		'MIT 類似',
		// A full-width digit, as typed on a Japanese keyboard
		'GPL２',
	])('does not guess a license from parts of %j', (text) => {
		expect(() => correctSpdx(text)).toThrow(PyprojectError)
	})

	it.each([
		['Proprietary', { text: 'Proprietary' }],
		['', undefined],
		[' ', undefined],
	])('keeps the rest of a project with the license %j', (license, expected) => {
		const content = `[project]\nname = "test"\nlicense = ${JSON.stringify(license)}`

		for (const unknownKeyPolicy of ['passthrough', 'strip'] as const) {
			expect(parsePyproject(content, { unknownKeyPolicy }).project).toEqual({
				license: expected,
				name: 'test',
				rawName: 'test',
			})
		}

		expect(() => parsePyproject(content, { unknownKeyPolicy: 'error' })).toThrow(PyprojectError)
	})

	it('keeps every license in compound expressions with lowercase operators', () => {
		// Before spdx-correct 4, these were reduced to a single license, such as "Apache-2.0"
		expect(correctSpdx('MIT or Apache-2.0')).toBe('MIT or Apache-2.0')
		expect(correctSpdx('MIT and BSD-3-Clause')).toBe('MIT and BSD-3-Clause')
	})

	it('throws for uncorrectable SPDX', () => {
		expect(() => correctSpdx('NOT-A-REAL-LICENSE-XYZ')).toThrow(PyprojectError)
	})
})

// ---------------------------------------------------------------------------
// camelCase conversion (via readPyproject with default camelCase: true)
// ---------------------------------------------------------------------------

describe('camelCase key conversion', () => {
	it('converts build-system keys via readPyproject', async () => {
		const temporaryDirectory = path.join(fixturesDirectory, '__tmp_camel_bs__')
		await fs.mkdir(temporaryDirectory, { recursive: true })
		await fs.writeFile(
			path.join(temporaryDirectory, 'pyproject.toml'),
			'[build-system]\nbuild-backend = "setuptools.build_meta"\nrequires = ["setuptools"]\nbackend-path = ["src"]\n',
		)
		try {
			const result = await readPyproject(temporaryDirectory)
			expect(result.buildSystem?.buildBackend).toBe('setuptools.build_meta')
			expect(result.buildSystem?.backendPath).toEqual(['src'])
		} finally {
			await fs.rm(temporaryDirectory, { recursive: true })
		}
	})

	it('converts project kebab-case keys via readPyproject', async () => {
		const temporaryDirectory = path.join(fixturesDirectory, '__tmp_camel_proj__')
		await fs.mkdir(temporaryDirectory, { recursive: true })
		await fs.writeFile(
			path.join(temporaryDirectory, 'pyproject.toml'),
			'[project]\nname = "test"\nrequires-python = ">=3.8"\n\n[project.optional-dependencies]\ndev = ["pytest"]\n',
		)
		try {
			const result = await readPyproject(temporaryDirectory)
			expect(result.project?.requiresPython).toBe('>=3.8')
			expect(result.project?.optionalDependencies).toEqual({ dev: ['pytest'] })
		} finally {
			await fs.rm(temporaryDirectory, { recursive: true })
		}
	})

	it('raw schemas output raw keys (no camelCase)', () => {
		const schema = createBuildSystemSchema('passthrough')
		const result = schema.parse({
			'backend-path': ['src'],
			'build-backend': 'setuptools.build_meta',
			requires: ['setuptools'],
		})
		expect(result['build-backend']).toBe('setuptools.build_meta')
		expect(result['backend-path']).toEqual(['src'])
	})

	it('raw schemas output raw project keys', () => {
		const schema = createProjectSchema('passthrough')
		const result = schema.parse({
			'entry-points': { group: { name: 'module:func' } },
			'gui-scripts': { app: 'app:main' },
			name: 'test',
			'optional-dependencies': { dev: ['pytest'] },
			'requires-python': '>=3.8',
		})
		expect(result['requires-python']).toBe('>=3.8')
		expect(result['optional-dependencies']).toEqual({ dev: ['pytest'] })
		expect(result['gui-scripts']).toEqual({ app: 'app:main' })
		expect(result['entry-points']).toEqual({ group: { name: 'module:func' } })
	})

	it('converts top-level build-system key via readPyproject', async () => {
		const temporaryDirectory = path.join(fixturesDirectory, '__tmp_camel_top__')
		await fs.mkdir(temporaryDirectory, { recursive: true })
		await fs.writeFile(
			path.join(temporaryDirectory, 'pyproject.toml'),
			'[build-system]\nbuild-backend = "setuptools.build_meta"\nrequires = ["setuptools"]\n',
		)
		try {
			const result = await readPyproject(temporaryDirectory)
			expect(result.buildSystem).toBeDefined()
			expect(result.buildSystem?.buildBackend).toBe('setuptools.build_meta')
		} finally {
			await fs.rm(temporaryDirectory, { recursive: true })
		}
	})
})

// ---------------------------------------------------------------------------
// camelCase: false mode (raw key output)
// ---------------------------------------------------------------------------

describe('camelCase: false mode', () => {
	it('returns raw keys when camelCase is false', async () => {
		const temporaryDirectory = path.join(fixturesDirectory, '__tmp_raw_mode__')
		await fs.mkdir(temporaryDirectory, { recursive: true })
		await fs.writeFile(
			path.join(temporaryDirectory, 'pyproject.toml'),
			'[build-system]\nbuild-backend = "setuptools.build_meta"\nrequires = ["setuptools"]\n\n[project]\nname = "test"\nrequires-python = ">=3.8"\n',
		)
		try {
			const result = await readPyproject(temporaryDirectory, { camelCase: false })
			expect(result['build-system']?.['build-backend']).toBe('setuptools.build_meta')
			expect(result.project?.['requires-python']).toBe('>=3.8')
			expect(result.project?.name).toBe('test')
		} finally {
			await fs.rm(temporaryDirectory, { recursive: true })
		}
	})

	it('preserves raw dependency-groups key when camelCase is false', async () => {
		const temporaryDirectory = path.join(fixturesDirectory, '__tmp_raw_depgroups__')
		await fs.mkdir(temporaryDirectory, { recursive: true })
		await fs.writeFile(
			path.join(temporaryDirectory, 'pyproject.toml'),
			'[dependency-groups]\ndev = ["pytest"]\n',
		)
		try {
			const result = await readPyproject(temporaryDirectory, { camelCase: false })
			expect(result['dependency-groups']).toEqual({ dev: ['pytest'] })
		} finally {
			await fs.rm(temporaryDirectory, { recursive: true })
		}
	})
})

// ---------------------------------------------------------------------------
// PEP 735 dependency-groups
// ---------------------------------------------------------------------------

describe('PEP 735 dependency-groups', () => {
	it('parses string-only dependency groups', () => {
		const schema = createPyprojectSchema('passthrough')
		const result = schema.parse({
			'dependency-groups': {
				dev: ['pytest>=7', 'coverage'],
				docs: ['sphinx'],
			},
		})
		expect(result['dependency-groups']).toEqual({
			dev: ['pytest>=7', 'coverage'],
			docs: ['sphinx'],
		})
	})

	it('parses include-group references', () => {
		const schema = createPyprojectSchema('passthrough')
		const result = schema.parse({
			'dependency-groups': {
				test: ['pytest>7'],
				'typing-test': [{ 'include-group': 'typing' }, { 'include-group': 'test' }, 'useful-types'],
			},
		})
		expect(result['dependency-groups']?.['typing-test']).toEqual([
			{ 'include-group': 'typing' },
			{ 'include-group': 'test' },
			'useful-types',
		])
	})

	it('keeps raw dependency-groups key in schema output', () => {
		const schema = createPyprojectSchema('passthrough')
		const result = schema.parse({
			'dependency-groups': { dev: ['ruff'] },
		})
		expect(result['dependency-groups']).toBeDefined()
	})
})

// ---------------------------------------------------------------------------
// Error cases
// ---------------------------------------------------------------------------

describe('unknownKeyPolicy modes', () => {
	it('error mode rejects unknown keys in project', () => {
		const schema = createProjectSchema('error')
		expect(() => schema.parse({ name: 'test', 'unknown-key': 'value' })).toThrow()
	})

	it('passthrough mode keeps unknown keys in project', () => {
		const schema = createProjectSchema('passthrough')
		const result = schema.parse({ name: 'test', 'unknown-key': 'value' })
		expect(result.name).toBe('test')
		expect((result as Record<string, unknown>)['unknown-key']).toBe('value')
	})

	it('strip mode silently removes unknown keys in project', () => {
		const schema = createProjectSchema('strip')
		const result = schema.parse({ name: 'test', 'unknown-key': 'value' })
		expect(result.name).toBe('test')
		expect('unknown-key' in result).toBe(false)
	})

	it('error mode rejects unknown tools in tool table', () => {
		const schema = createPyprojectSchema('error')
		expect(() =>
			schema.parse({
				tool: {
					// eslint-disable-next-line ts/naming-convention
					some_unknown_tool: { key: 'value' },
				},
			}),
		).toThrow()
	})

	it('strip mode removes unknown tools from tool table', () => {
		const schema = createPyprojectSchema('strip')
		const result = schema.parse({
			tool: {
				// eslint-disable-next-line ts/naming-convention
				some_unknown_tool: { key: 'value' },
			},
		})

		const tool = result.tool as Record<string, unknown>
		expect(tool.some_unknown_tool).toBeUndefined()
	})

	it('unknownKeyPolicy works via options object', async () => {
		const temporaryDirectory = path.join(fixturesDirectory, '__tmp_opts_ukp__')
		await fs.mkdir(temporaryDirectory, { recursive: true })
		await fs.writeFile(
			path.join(temporaryDirectory, 'pyproject.toml'),
			'[project]\nname = "test"\nunknown-key = "value"\n',
		)
		try {
			await expect(
				readPyproject(temporaryDirectory, { unknownKeyPolicy: 'error' }),
			).rejects.toThrow(PyprojectError)
		} finally {
			await fs.rm(temporaryDirectory, { recursive: true })
		}
	})
})

// ---------------------------------------------------------------------------
// Values that don't match the schema
// ---------------------------------------------------------------------------

describe('values that do not match the schema', () => {
	it.each(['passthrough', 'strip'] as const)(
		'leaves them out and keeps the rest in %s mode',
		(unknownKeyPolicy) => {
			const warnings = collectWarnings()
			const result = parsePyproject(
				`
[project]
name = "test"
version = 1.0
keywords = [1, "a", 2, 3, "b"]

[tool.poetry]
authors = ["Ada <ada@example.com>"]
scripts = { tides = "tides:main", legacy = { reference = "bin/legacy", type = "file" } }

[tool.pytest.ini_options]
filterwarnings = "error"
testpaths = ["test"]
`,
				{ unknownKeyPolicy },
			)

			expect(result).toEqual({
				project: { keywords: ['a', 'b'], name: 'test', rawName: 'test' },
				tool: {
					poetry: {
						authors: ['Ada <ada@example.com>'],
						scripts: { tides: 'tides:main' },
					},
					pytest: { iniOptions: { testpaths: ['test'] } },
				},
			})
			expect(warnings).toHaveLength(1)
			for (const name of [
				'project.version',
				'project.keywords.0',
				'project.keywords.2',
				'project.keywords.3',
				'tool.poetry.scripts.legacy',
				'tool.pytest.ini_options.filterwarnings',
			]) {
				expect(warnings[0]).toContain(`- ${name}: Invalid input`)
			}
		},
	)

	it('leaves out objects without a required value', () => {
		const warnings = collectWarnings()
		const result = parsePyproject(`
[[tool.poetry.source]]
priority = "primary"

[[tool.poetry.source]]
name = "one"
url = "https://example.com/one"

[[tool.poetry.source]]
name = 2
url = 2

[[tool.poetry.source]]
name = "three"
url = "https://example.com/three"
`)

		expect(result.tool?.poetry?.source).toEqual([
			{ name: 'one', url: 'https://example.com/one' },
			{ name: 'three', url: 'https://example.com/three' },
		])
		expect(warnings).toHaveLength(1)
		expect(warnings[0]).toContain('tool.poetry.source.0.url: Invalid input')
	})

	it('handles many of them quickly', () => {
		collectWarnings()
		const keywords = Array.from({ length: 20_000 }, (_, index) => index)
		const result = parsePyproject(`[project]\nname = "test"\nkeywords = [${keywords.join(',')}]`)

		expect(result.project).toMatchObject({ keywords: [], name: 'test' })
	})

	it('rejects them in error mode', () => {
		const warnings = collectWarnings()
		expect(() =>
			parsePyproject('[tool.pytest.ini_options]\nfilterwarnings = "error"', {
				unknownKeyPolicy: 'error',
			}),
		).toThrow('tool.pytest.ini_options.filterwarnings: Invalid input')
		expect(warnings).toEqual([])
	})
})

// ---------------------------------------------------------------------------
// Unknown tool passthrough
// ---------------------------------------------------------------------------

describe('unknown tool passthrough', () => {
	it('passes through unknown tools as-is', () => {
		const schema = createPyprojectSchema('passthrough')
		const result = schema.parse({
			tool: {
				// eslint-disable-next-line ts/naming-convention
				some_unknown_tool: { key: 'value', nested: { a: 1 } },
			},
		})

		const tool = result.tool as Record<string, unknown>
		expect(tool.some_unknown_tool).toEqual({
			key: 'value',
			nested: { a: 1 },
		})
	})
})

// ---------------------------------------------------------------------------
// Real-world fixture smoke tests
// ---------------------------------------------------------------------------

describe('real-world fixtures', () => {
	it('parses all fixture files without throwing (non-strict)', { timeout: 60_000 }, async () => {
		const warnings = collectWarnings()
		const files = await fs.readdir(fixturesDirectory)
		const tomlFiles = files.filter((f) => f.endsWith('.toml'))
		expect(tomlFiles.length).toBeGreaterThan(300)

		const errors: Array<{ error: string; file: string }> = []

		await Promise.all(
			tomlFiles.map(async (file) => {
				try {
					await readPyproject(path.join(fixturesDirectory, file))
				} catch (error) {
					errors.push({
						error: error instanceof Error ? error.message : String(error),
						file,
					})
				}
			}),
		)

		expect(warnings).toEqual([])
		if (errors.length === 0) {
			return
		}

		const summary = errors
			.slice(0, 10)
			.map((entry) => `  ${entry.file}: ${entry.error.split('\n', 1)[0]}`)
			.join('\n')
		throw new Error(
			`${String(errors.length)}/${String(tomlFiles.length)} fixtures failed:\n${summary}`,
		)
	})

	it('parses all fixture files with camelCase: false', { timeout: 60_000 }, async () => {
		const files = await fs.readdir(fixturesDirectory)
		const tomlFiles = files.filter((f) => f.endsWith('.toml'))
		expect(tomlFiles.length).toBeGreaterThan(300)

		const errors: Array<{ error: string; file: string }> = []

		await Promise.all(
			tomlFiles.map(async (file) => {
				try {
					await readPyproject(path.join(fixturesDirectory, file), { camelCase: false })
				} catch (error) {
					errors.push({
						error: error instanceof Error ? error.message : String(error),
						file,
					})
				}
			}),
		)

		if (errors.length === 0) {
			return
		}

		const summary = errors
			.slice(0, 10)
			.map((entry) => `  ${entry.file}: ${entry.error.split('\n', 1)[0]}`)
			.join('\n')
		throw new Error(
			`${String(errors.length)}/${String(tomlFiles.length)} fixtures failed (camelCase: false):\n${summary}`,
		)
	})

	it(
		'parses non-blacklisted fixture files with error-level unknownKeyPolicy',
		{ timeout: 60_000 },
		async () => {
			// Fixtures that fail error-level validation.
			// Each entry is commented with the unrecognized keys / unknown tools causing the failure.
			const errorBlacklist = new Set([
				// unknown tool: crewai
				'agenticfsu-quantbot.pyproject.toml',
				// unknown tool: oxt
				'amourspirit-libreoffice-python-path-ext.pyproject.toml',
				// unknown tools: doc8, nbqa, poetry_bumpversion, poetry-sort
				'appliedai-gmbh-armscan-env.pyproject.toml',
				// unknown tool: kedro
				'bartoszzolkiewski-asi.pyproject.toml',
				// unknown tool: codeflash
				'bbelderbos-code-quality.pyproject.toml',
				// unknown tool: check-manifest
				'brisvag-waretomo.pyproject.toml',
				// unknown tool: flakeheaven
				'craigtrim-lingpatlab.pyproject.toml',
				// unknown tool: uv_build
				'douile-friends-queue.pyproject.toml',
				// unknown tool: chango
				'eatsky1006-python-telegram-bot.pyproject.toml',
				// unknown tool: bumpver
				'gardenerik-django-policies.pyproject.toml',
				// unknown tool: dephell
				'ig248-tensorpandas.pyproject.toml',
				// unknown tool: scikit-build
				'iitpvisionlab-adrt.pyproject.toml',
				// unknown tool: poetry-dynamic-versioning
				'kaisbn-openly.pyproject.toml',
				// unknown tool: pydantic-mypy
				'lucas-six-python-cookbook.pyproject.toml',
				// unknown tool: uv-dynamic-versioning
				'omniagentpay-omniagentpay.pyproject.toml',
				// unknown tool: build_sphinx
				'salt-extensions-saltext-github.pyproject.toml',
				// unknown tool: coverage_rich
				'waylonwalker-coverage-rich.pyproject.toml',
			])

			const files = await fs.readdir(fixturesDirectory)
			const tomlFiles = files.filter((f) => f.endsWith('.toml') && !errorBlacklist.has(f))
			expect(tomlFiles.length).toBeGreaterThan(250)

			const errors: Array<{ error: string; file: string }> = []

			await Promise.all(
				tomlFiles.map(async (file) => {
					try {
						await readPyproject(path.join(fixturesDirectory, file), {
							unknownKeyPolicy: 'error',
						})
					} catch (error) {
						errors.push({
							error: error instanceof Error ? error.message : String(error),
							file,
						})
					}
				}),
			)

			if (errors.length === 0) {
				return
			}

			const summary = errors
				.slice(0, 10)
				.map((entry) => `  ${entry.file}: ${entry.error.split('\n', 1)[0]}`)
				.join('\n')
			throw new Error(
				`${String(errors.length)}/${String(tomlFiles.length)} fixtures failed error-level validation:\n${summary}`,
			)
		},
	)
})
