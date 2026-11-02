#!/usr/bin/env python3
"""Sort simple string-literal Set/array blocks in the guard sources.

Only blocks where every line is one string literal are touched, so this cannot
reorder mixed/structural code or regex alternatives.
"""
from pathlib import Path
import re

ROOT = Path('/home/wd/pi-shell-filter-guard/src')
FILES = [ROOT / 'bash/guard.ts', ROOT / 'powershell/guard.ts', *sorted((ROOT / 'common').glob('*.ts'))]

set_re = re.compile(r'(new Set\(\[\n)((?:[ \t]*"[^"\n]*",?[ \t]*\n)+)([ \t]*\]\))')
array_re = re.compile(r'(=\s*\[\n)((?:[ \t]*"[^"\n]*",?[ \t]*\n)+)([ \t]*\];)')


def sort_body(body: str) -> str:
    lines = [line for line in body.splitlines() if line.strip()]
    if not lines:
        return body
    if not all(re.fullmatch(r'[ \t]*"[^"\n]*",?[ \t]*', line) for line in lines):
        return body
    def key(line: str) -> str:
        return re.search(r'"([^"]*)"', line).group(1)
    return '\n'.join(sorted(lines, key=key)) + '\n'


def transform(text: str) -> str:
    def repl_set(m):
        return m.group(1) + sort_body(m.group(2)) + m.group(3)

    def repl_array(m):
        return m.group(1) + sort_body(m.group(2)) + m.group(3)

    text = set_re.sub(repl_set, text)
    text = array_re.sub(repl_array, text)
    return text



one_set_re = re.compile(r'new Set\(\[([^\]\n]*)\]\)')
one_array_re = re.compile(r'(=\s*\[)([^\]\n]*)(\];)')


def sort_inline(items: str) -> str:
    parts = [item.strip() for item in items.split(',') if item.strip()]
    if not parts or not all(re.fullmatch(r'"[^"\n]*"', item) for item in parts):
        return items
    return ', '.join(sorted(parts, key=lambda item: item.strip('"')))


def transform_inline(text: str) -> str:
    text = one_set_re.sub(lambda m: 'new Set([' + sort_inline(m.group(1)) + '])', text)
    text = one_array_re.sub(lambda m: m.group(1) + sort_inline(m.group(2)) + m.group(3), text)
    return text

for path in FILES:
    before = path.read_text()
    after = transform_inline(transform(before))
    if after != before:
        path.write_text(after)
        print('sorted', path)
    else:
        print('unchanged', path)
