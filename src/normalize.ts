import spdxCorrect from 'spdx-correct'
import spdxValidate from 'spdx-expression-validate'
import { PyprojectError } from './error'

/** Words in license names that don't tell one license from another. */
const genericWords = new Set(['licence', 'license', 'public', 'software', 'the', 'v', 'version'])

/** Words in license names and their counterparts in SPDX ids. */
const counterparts = new Map([
	['affero', 'agpl'],
	['boost', 'bsl'],
	['eclipse', 'epl'],
	['general', 'gpl'],
	['gnu', 'gpl'],
	['lesser', 'lgpl'],
	['mozilla', 'mpl'],
	['new', '3'],
	['simplified', '2'],
])

/**
 * PEP 503 name normalization: lowercase, replace runs of [-_.] with a single
 * hyphen.
 */
export function normalizePep503Name(name: string): string {
	return name.toLowerCase().replaceAll(/[\-_.]+/gv, '-')
}

export type NormalizedReadme = string | { contentType?: string; text: string }

export type NormalizedLicense =
	| { file: string; spdx?: undefined; text?: undefined }
	| { file?: undefined; spdx: string; text?: undefined }
	| { file?: undefined; spdx?: undefined; text: string }

/**
 * Validate and optionally correct an SPDX expression.
 */
export function correctSpdx(expression: string): string {
	if (spdxValidate(expression)) {
		return expression
	}

	// A correction can be a guess from a few letters, like "MIT" for "Limited"
	const corrected = spdxCorrect(expression)
	if (corrected !== null && coversText(corrected, expression)) {
		return corrected
	}

	throw new PyprojectError(`Invalid SPDX license expression: "${expression}"`)
}

/**
 * Check that an SPDX expression accounts for everything a text says.
 */
function coversText(expression: string, text: string): boolean {
	const words = new Set(splitLicenseWords(expression))
	return splitLicenseWords(text)
		.filter((word) => !genericWords.has(word))
		.every((word) => words.has(counterparts.get(word) ?? word) || words.has(`${word}.0`))
}

/**
 * Split a license name or SPDX expression into comparable words, such as "gpl",
 * "2.0" and "+" for "GPL-2.0-or-later".
 */
function splitLicenseWords(text: string): string[] {
	return (
		text
			.toLowerCase()
			// "GNU" and "General" stand for the GPL, except in the names of the AGPL and LGPL
			.replaceAll(/gnu[^\p{L}\p{N}]+(affero|agpl|lesser|lgpl)/gv, '$1')
			.replaceAll(/(affero|lesser)[^\p{L}\p{N}]+general/gv, '$1')
			.replaceAll(/or[\s\-]later/gv, '+')
			.match(/\p{L}+(?=v\d)|\p{L}+|\p{N}+(?:\.\p{N}+)*|\+/gv) ?? []
	)
}
