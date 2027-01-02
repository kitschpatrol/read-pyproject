import type { z } from 'zod'
import { parse } from 'smol-toml'
import type { PyprojectData, PyprojectOptions, RawPyprojectData } from './types'
import { deepCamelCaseKeys } from './camel-case'
import { PyprojectError } from './error'
import { log } from './log'
import { createPyprojectSchema } from './schema/pyproject'

/**
 * Parse, validate, and normalize a pyproject.toml content string.
 *
 * @param content - The TOML content string to parse.
 * @param options - Options for parsing and key conversion.
 *
 * @returns The parsed pyproject data, with keys in camelCase by default.
 */
export function parsePyproject(
	content: string,
	options?: PyprojectOptions & { camelCase?: true },
): PyprojectData
export function parsePyproject(
	content: string,
	options: PyprojectOptions & { camelCase: false },
): RawPyprojectData
export function parsePyproject(
	content: string,
	options: PyprojectOptions = {},
): PyprojectData | RawPyprojectData {
	const { camelCase: camelCaseKeys = true, unknownKeyPolicy = 'passthrough' } = options

	let parsed: unknown
	try {
		parsed = parse(content)
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		throw new PyprojectError(`Invalid TOML: ${message}`, {
			cause: error instanceof Error ? error : new Error(String(error)),
		})
	}

	const schema = createPyprojectSchema(unknownKeyPolicy)

	let result: ReturnType<typeof schema.safeParse>
	try {
		result = schema.safeParse(parsed)

		// Tools accept more than the schemas describe, so one value must not cost the whole file
		if (unknownKeyPolicy !== 'error' && !result.success) {
			log.warn(
				`Left out parts of pyproject.toml because of values that don't match the schema:\n${formatIssues(result.error.issues)}`,
			)
			while (parsed !== undefined && !result.success) {
				parsed = omitInvalidValues(parsed, result.error.issues)
				result = schema.safeParse(parsed)
			}
		}
	} catch (error) {
		if (error instanceof PyprojectError) {
			throw error
		}

		throw new PyprojectError(
			`Validation failed: ${error instanceof Error ? error.message : String(error)}`,
			{
				cause: error instanceof Error ? error : new Error(String(error)),
			},
		)
	}

	if (!result.success) {
		throw new PyprojectError(`Validation failed:\n${formatIssues(result.error.issues)}`, {
			cause: result.error,
		})
	}

	return camelCaseKeys ? (deepCamelCaseKeys(result.data) as PyprojectData) : result.data
}

function formatIssues(issues: z.core.$ZodIssue[]): string {
	return issues.map(({ message, path }) => `  - ${path.join('.')}: ${message}`).join('\n')
}

/**
 * Copy a value without the parts that don't match the schema. Returns undefined
 * if the value itself doesn't match or lacks something required.
 */
function omitInvalidValues(value: unknown, issues: z.core.$ZodIssue[], depth = 0): unknown {
	if (issues.some(({ path }) => path.length === depth)) {
		return undefined
	}

	const entries = new Map(Object.entries(value as Record<string, unknown>))
	const issuesByKey = Map.groupBy(issues, ({ path }) => String(path[depth]))

	for (const [key, keyIssues] of issuesByKey) {
		if (!entries.has(key)) {
			return undefined
		}

		const rest = omitInvalidValues(entries.get(key), keyIssues, depth + 1)
		if (rest === undefined) {
			entries.delete(key)
		} else {
			entries.set(key, rest)
		}
	}

	return Array.isArray(value)
		? Array.from(entries, ([, item]) => item)
		: Object.fromEntries(entries)
}
