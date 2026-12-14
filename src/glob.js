/**
 * Compile a glob (`**`, `*`, `?`) to a RegExp over posix paths.
 * A pattern without a slash matches the basename at any depth.
 * @param {string} pattern
 * @returns {RegExp}
 */
export function globToRegExp(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') {
      if (pattern[i + 2] === '/') { re += '(?:.*/)?'; i += 2; } else { re += '.*'; i += 1; }
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(pattern.includes('/') ? `^${re}$` : `^(?:.*/)?${re}$`);
}

/** @param {string[]} patterns @returns {(file: string) => boolean} */
export function matcher(patterns) {
  const res = patterns.map(globToRegExp);
  return (file) => res.some((r) => r.test(file));
}
