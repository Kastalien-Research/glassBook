from __future__ import annotations

import importlib.util
import pathlib
import tempfile
import unittest


SCRIPT_PATH = pathlib.Path(__file__).parents[1] / "glassbook_loop_lint.py"
SPEC = importlib.util.spec_from_file_location("glassbook_loop_lint", SCRIPT_PATH)
assert SPEC is not None and SPEC.loader is not None
LINTER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(LINTER)


def valid_spec() -> dict[str, object]:
    return {
        field: []
        if field in {"steps", "failure_modes"}
        else "candidate"
        if field == "status"
        else "value"
        for field in LINTER.REQUIRED_FIELDS
    }


class LoopSpecSchemaValidationTest(unittest.TestCase):
    def lint(self, data: dict[str, object]) -> list[str]:
        assert LINTER.yaml is not None
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / "loop.yaml"
            path.write_text(LINTER.yaml.safe_dump(data))
            return LINTER.lint_with_yaml(path)

    def test_rejects_non_string_and_malformed_ids(self) -> None:
        for invalid_id in (123, "Bad_ID"):
            with self.subTest(invalid_id=invalid_id):
                data = valid_spec()
                data["id"] = invalid_id
                self.assertTrue(any("field id" in error for error in self.lint(data)))

    def test_rejects_status_outside_schema_enum(self) -> None:
        data = valid_spec()
        data["status"] = "prod"
        self.assertIn(
            "field status must be one of: draft, candidate, production, deprecated",
            self.lint(data),
        )

    def test_rejects_steps_that_are_not_an_array(self) -> None:
        data = valid_spec()
        data["steps"] = "not-an-array"
        self.assertIn("field steps must be an array", self.lint(data))


class LoopSpecPathValidationTest(unittest.TestCase):
    def test_rejects_missing_path_even_when_another_path_has_yaml(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / "loop.yaml").write_text("id: valid-loop\n")
            missing = root / "metta"

            with self.assertRaisesRegex(ValueError, f"not a YAML file or directory: {missing}"):
                LINTER.iter_spec_files([str(root), str(missing)])


if __name__ == "__main__":
    unittest.main()
