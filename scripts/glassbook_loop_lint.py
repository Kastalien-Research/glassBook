#!/usr/bin/env python3
"""Lightweight linter for glassBook loop specs.

This script has no required third-party dependencies. If PyYAML is installed, it
uses real YAML parsing. Otherwise it falls back to conservative top-level field
presence checks.
"""

from __future__ import annotations

import argparse
import pathlib
import re
import sys
from typing import Iterable

REQUIRED_FIELDS = [
    "id",
    "version",
    "name",
    "status",
    "owner",
    "goal",
    "trigger",
    "human_inputs",
    "machine_inputs",
    "roles",
    "steps",
    "verification",
    "stopping_rules",
    "outputs",
    "metrics",
    "memory_updates",
    "failure_modes",
    "escalation",
]

try:
    import yaml  # type: ignore
except Exception:  # pragma: no cover - fallback is intentional
    yaml = None


def iter_spec_files(paths: Iterable[str]) -> list[pathlib.Path]:
    files: list[pathlib.Path] = []
    for raw in paths:
        path = pathlib.Path(raw)
        if path.is_dir():
            files.extend(sorted(path.rglob("*.yaml")))
            files.extend(sorted(path.rglob("*.yml")))
        elif path.is_file() and path.suffix in {".yaml", ".yml"}:
            files.append(path)
        else:
            raise ValueError(f"not a YAML file or directory: {path}")
    return files


def lint_with_yaml(path: pathlib.Path) -> list[str]:
    try:
        data = yaml.safe_load(path.read_text()) if yaml is not None else None
    except Exception as exc:
        return [f"YAML parse error: {exc}"]

    if not isinstance(data, dict):
        return ["spec must parse to a mapping/object"]

    errors: list[str] = []
    for field in REQUIRED_FIELDS:
        if field not in data:
            errors.append(f"missing required field: {field}")
    if "id" in data and not isinstance(data["id"], str):
        errors.append("field id must be a string")
    if (
        "id" in data
        and isinstance(data["id"], str)
        and re.fullmatch(r"[a-z0-9][a-z0-9-]*", data["id"]) is None
    ):
        errors.append("field id must match ^[a-z0-9][a-z0-9-]*$")
    if data.get("status") not in {"draft", "candidate", "production", "deprecated"}:
        errors.append("field status must be one of: draft, candidate, production, deprecated")
    if "steps" in data and not isinstance(data["steps"], list):
        errors.append("field steps must be an array")
    return errors


def lint_with_text(path: pathlib.Path) -> list[str]:
    text = path.read_text()
    errors: list[str] = []
    for field in REQUIRED_FIELDS:
        pattern = rf"(?m)^{re.escape(field)}\s*:"
        if re.search(pattern, text) is None:
            errors.append(f"missing required top-level-looking field: {field}")
    return errors


def lint_file(path: pathlib.Path) -> list[str]:
    if yaml is not None:
        return lint_with_yaml(path)
    return lint_with_text(path)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Lint glassBook loop specs.")
    parser.add_argument("paths", nargs="+", help="YAML files or directories to lint")
    args = parser.parse_args(argv)

    files = iter_spec_files(args.paths)
    if not files:
        print("No YAML loop spec files found.", file=sys.stderr)
        return 1

    failed = False
    for file in files:
        errors = lint_file(file)
        if errors:
            failed = True
            print(f"FAIL {file}")
            for error in errors:
                print(f"  - {error}")
        else:
            print(f"OK   {file}")

    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
