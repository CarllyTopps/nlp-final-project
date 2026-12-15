"""Pytest fixtures for shared cross-component NLP QA tests."""

from __future__ import annotations

from pathlib import Path

import pytest

from .synthetic_fixtures import (
    SyntheticReleaseArtifact,
    write_qa_release_dir,
    write_qa_release_zip,
)


@pytest.fixture()
def qa_release_zip(tmp_path: Path) -> SyntheticReleaseArtifact:
    """Clean synthetic miniature release ZIP with verified digests."""
    return write_qa_release_zip(tmp_path / "qa_synthetic_training.zip")


@pytest.fixture()
def qa_release_dir(tmp_path: Path) -> Path:
    """Clean synthetic miniature release directory nested under `training/`."""
    return write_qa_release_dir(tmp_path / "qa_synthetic_dir", nested_training_dir=True)
