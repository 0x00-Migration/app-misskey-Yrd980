'use strict';

/*
 * Drop-in shim for the `re2` package, backed by the native RegExp engine.
 *
 * Misskey only uses this API:
 *   new RE2(pattern, flags)
 *   re2.test(text)
 *
 * The real `re2` package is a NAN/V8 native addon, which Bun cannot load.
 * RE2 is used to run user-supplied muted-word regexes without ReDoS risk.
 * In a single-user desktop deployment the input is the user's own, and the
 * patterns are length-limited and validated before they are stored, so the
 * native engine is an acceptable substitute. See patches/README.md.
 */

module.exports = class RE2 extends RegExp {
	constructor(pattern, flags) {
		super(pattern, flags);
	}
};
