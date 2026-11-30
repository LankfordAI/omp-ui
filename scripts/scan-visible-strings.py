#!/usr/bin/env python3
"""List renderer chrome literals that may still need a t() key, and gate sentence case.

Read-only heuristic for issue #363. Review hits manually: brand names, hotkeys,
paths, commands, and data labels are intentionally outside localization.

With --lowercase (npm run copy:check) it also gates sentence case (ADR-0102):
it keeps only candidates that start with a lowercase letter and are not listed
in scripts/visible-strings-lowercase.allow (`relative/path.tsx: exact text`
per line; blank lines and # comments ignored), prints them, and exits 1 when
any remain.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "packages/desktop/src/renderer/src"
ALLOW = Path(__file__).resolve().parent / "visible-strings-lowercase.allow"
INLINE = re.compile(r">([^<>{}\n]*[A-Za-z][^<>{}\n]*)</")
BARE = re.compile(r"^\s*([A-Za-z][^<>{}\n]*?)\s*$")
ATTR = re.compile(r'\b(?:label|title|placeholder|aria-label|alt)="([^"]*[A-Za-z][^"]*)"')
CODE_CHARS = set(";()=:,`+&|!")


def candidates(path: Path):
    lines = path.read_text(encoding="utf-8").splitlines()
    in_comment = False
    for index, line in enumerate(lines):
        stripped = line.strip()
        if in_comment:
            in_comment = "*/" not in line
            continue
        if stripped.startswith("/*") or stripped.startswith("*"):
            in_comment = "*/" not in line
            continue
        if not stripped or stripped.startswith("//") or "{/*" in line:
            continue
        match = INLINE.search(line)
        if match and match.group(1).strip():
            yield index + 1, "inline", match.group(1).strip()
            continue
        match = BARE.match(line)
        following = lines[index + 1].lstrip() if index + 1 < len(lines) else ""
        if match and not (set(match.group(1)) & CODE_CHARS) and following.startswith("</"):
            yield index + 1, "line", match.group(1)
            continue
        for match in ATTR.finditer(line):
            yield index + 1, "attr", match.group(1)


def allowlist() -> set[str]:
    if not ALLOW.exists():
        return set()
    entries = set()
    for raw in ALLOW.read_text(encoding="utf-8").splitlines():
        entry = raw.strip()
        if entry and not entry.startswith("#"):
            entries.add(entry)
    return entries


def main() -> int:
    lowercase = "--lowercase" in sys.argv[1:]
    allowed = allowlist() if lowercase else set()
    hits = 0
    for path in sorted(ROOT.rglob("*.tsx")):
        if path.name.endswith(".test.tsx"):
            continue
        rel = path.relative_to(ROOT)
        for line, kind, text in candidates(path):
            if lowercase and (not re.match(r"[a-z]", text) or f"{rel}: {text}" in allowed):
                continue
            print(f"{rel}:{line}: {kind}: {text}")
            hits += 1
    print(f"\n{hits} {'lowercase ' if lowercase else ''}candidate(s)")
    return 1 if hits else 0


if __name__ == "__main__":
    sys.exit(main())
