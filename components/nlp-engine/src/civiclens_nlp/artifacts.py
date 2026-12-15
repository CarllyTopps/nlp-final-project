"""External checkpoint serialization, SHA-256 verification, and reload parity checks."""

from __future__ import annotations

import hashlib
import importlib.metadata
import json
import platform
import subprocess
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import numpy as np

from . import __version__
from .loader import ChecksumMismatchError
from .normalize import NORMALIZATION_VERSION
from .schema import ALLOWED_TEXT_COL, POS_LABEL
from .train import ExperimentRun, predict_with_threshold

ARTIFACT_SCHEMA_VERSION: int = 1
MODEL_FILENAME: str = "model.joblib"
METADATA_FILENAME: str = "metadata.json"

# Synthetic, non-sensitive probe sentences used solely to verify exact reload parity.
DEFAULT_RELOAD_PROBES: tuple[str, ...] = (
    "Please repair the flooded road drainage near the public school.",
    "Salamat po sa mabilis na aksyon ng opisina.",
    "Pakiayos po ang traffic light sa kanto <NAME> <URL> <NUM>",
    "Anong oras po bukas ang tanggapan bukas?",
    "NA",
)


class ArtifactLocationError(PermissionError):
    """Raised when an artifact write targets a Git repository worktree without override."""


class ArtifactParityError(RuntimeError):
    """Raised when a reloaded checkpoint fails bit-identical prediction/probability parity."""


@dataclass(frozen=True)
class SavedArtifact:
    """Paths and verified digest for a serialized model checkpoint."""

    directory: Path
    model_path: Path
    metadata_path: Path
    model_sha256: str
    metadata: dict[str, Any]


@dataclass(frozen=True)
class LoadedCheckpoint:
    """Verified, reloaded model checkpoint ready for pure inference."""

    pipeline: Any
    threshold: float
    provider_version: str
    normalization_version: str
    metadata: dict[str, Any]
    calibration_method: str | None = None
    confidence_calibrated: bool = False
    threshold_policy: str = "fixed"

    @property
    def decision_threshold(self) -> float:
        return self.threshold


def _nearest_git_root(path: Path) -> Path | None:
    resolved = path.resolve()
    for candidate in (resolved, *resolved.parents):
        if (candidate / ".git").exists():
            return candidate
    return None


def _active_project_git_roots() -> set[Path]:
    roots: set[Path] = set()
    for probe in (Path.cwd(), Path(__file__).resolve().parent):
        root = _nearest_git_root(probe)
        if root is not None:
            roots.add(root)
    return roots


def is_inside_git_repo(path: Path) -> bool:
    """Return True if `path` resides inside the active project or any non-home Git worktree."""
    resolved = path.resolve()
    for project_root in _active_project_git_roots():
        if resolved == project_root or resolved.is_relative_to(project_root):
            return True

    nearest = _nearest_git_root(resolved)
    if nearest is None:
        return False
    # Do not falsely treat a user's home-directory dotfiles repo (e.g. $HOME/.git)
    # as blocking external storage or system temp directories.
    try:
        if nearest == Path.home().resolve():
            return False
    except RuntimeError:
        pass
    return True


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _git_metadata(cwd: Path | None = None) -> dict[str, Any]:
    run_cwd = str(cwd or Path.cwd())

    def _run_git(args: list[str]) -> str | None:
        try:
            out = subprocess.check_output(
                ["git", *args],
                cwd=run_cwd,
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=5,
            )
            return out.strip()
        except Exception:
            return None

    commit = _run_git(["rev-parse", "HEAD"])
    branch = _run_git(["rev-parse", "--abbrev-ref", "HEAD"])
    status = _run_git(["status", "--porcelain"])
    return {
        "commit_sha": commit,
        "branch": branch,
        "dirty": bool(status) if status is not None else None,
    }


def _runtime_metadata() -> dict[str, Any]:
    packages: dict[str, str | None] = {}
    for pkg in ("numpy", "scipy", "pandas", "scikit-learn", "joblib", "pytest"):
        try:
            packages[pkg] = importlib.metadata.version(pkg)
        except importlib.metadata.PackageNotFoundError:
            packages[pkg] = None
    return {
        "civiclens_nlp_version": __version__,
        "python_version": sys.version.split()[0],
        "platform": platform.platform(),
        "packages": packages,
    }


def save_checkpoint(
    run: ExperimentRun,
    out_dir: str | Path,
    *,
    allow_inside_repo: bool = False,
    probe_texts: Sequence[str] = DEFAULT_RELOAD_PROBES,
    include_top_features: bool = False,
) -> SavedArtifact:
    """Save `model.joblib` + `metadata.json` outside Git and verify exact reload parity."""
    target_dir = Path(out_dir)
    if not allow_inside_repo and is_inside_git_repo(target_dir):
        raise ArtifactLocationError(
            f"Refusing to write model checkpoint inside a Git repository: {target_dir}. "
            "Write checkpoints to approved external storage outside Git."
        )

    target_dir.mkdir(parents=True, exist_ok=True)
    model_path = target_dir / MODEL_FILENAME
    metadata_path = target_dir / METADATA_FILENAME

    decision_threshold = float(run.decision_threshold)
    provider_version = f"civiclens-nlp-{__version__}-{run.config.experiment_id}"
    payload = {
        "artifact_schema_version": ARTIFACT_SCHEMA_VERSION,
        "provider_version": provider_version,
        "normalization_version": NORMALIZATION_VERSION,
        "text_column": ALLOWED_TEXT_COL,
        "pos_label": POS_LABEL,
        "threshold": decision_threshold,
        "decision_threshold": decision_threshold,
        "threshold_policy": run.config.threshold_policy,
        "calibration_method": run.calibration_method,
        "confidence_calibrated": bool(run.confidence_calibrated),
        "exploratory_only": run.config.exploratory_only,
        "pipeline": run.pipeline,
    }
    joblib.dump(payload, model_path, compress=3)
    model_sha256 = _sha256_file(model_path)

    # Automated reload parity check on synthetic probe sentences (no training text saved).
    reloaded_payload = joblib.load(model_path)
    reloaded_pipeline = reloaded_payload["pipeline"]
    reloaded_threshold = float(
        reloaded_payload.get("decision_threshold", reloaded_payload["threshold"])
    )
    orig_pred, orig_prob = predict_with_threshold(
        run.pipeline, probe_texts, threshold=decision_threshold
    )
    rel_pred, rel_prob = predict_with_threshold(
        reloaded_pipeline, probe_texts, threshold=reloaded_threshold
    )
    if not (
        np.array_equal(orig_pred, rel_pred)
        and np.allclose(orig_prob, rel_prob, rtol=0.0, atol=1e-12)
    ):
        raise ArtifactParityError(
            "Reloaded checkpoint predictions or probabilities diverged from in-memory model."
        )

    metadata: dict[str, Any] = {
        "artifact_schema_version": ARTIFACT_SCHEMA_VERSION,
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "provider_version": provider_version,
        "normalization_version": NORMALIZATION_VERSION,
        "exploratory_only": run.config.exploratory_only,
        "test_split_accessed": False,
        "decision_threshold": round(decision_threshold, 6),
        "threshold_policy": run.config.threshold_policy,
        "calibration_method": run.calibration_method,
        "confidence_calibrated": bool(run.confidence_calibrated),
        "config": run.config.to_dict(),
        "git": _git_metadata(),
        "runtime": _runtime_metadata(),
        "dataset_provenance": run.dataset_provenance,
        "artifact": {
            "filename": MODEL_FILENAME,
            "size_bytes": model_path.stat().st_size,
            "sha256": model_sha256,
            "reload_parity_verified": True,
            "reload_probe_count": len(probe_texts),
        },
        "train_summary": run.train_summary,
        "oof_report": run.oof_report,
        "cv_report": run.cv_report,
        "dev_report": run.dev_report,
    }
    if include_top_features and run.top_features is not None:
        metadata["top_features"] = run.top_features

    metadata_path.write_text(json.dumps(metadata, indent=2, sort_keys=True), encoding="utf-8")

    return SavedArtifact(
        directory=target_dir,
        model_path=model_path,
        metadata_path=metadata_path,
        model_sha256=model_sha256,
        metadata=metadata,
    )


def load_checkpoint(
    checkpoint_dir: str | Path,
    *,
    verify_sha256: bool = True,
    expected_sha256: str | None = None,
) -> LoadedCheckpoint:
    """Load and cryptographically verify a serialized checkpoint directory."""
    base = Path(checkpoint_dir)
    metadata_path = base / METADATA_FILENAME
    model_path = base / MODEL_FILENAME
    if not metadata_path.is_file() or not model_path.is_file():
        raise FileNotFoundError(
            f"Checkpoint directory must contain {MODEL_FILENAME} and {METADATA_FILENAME}: {base}"
        )

    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    expected_sha = metadata.get("artifact", {}).get("sha256")
    if verify_sha256 or expected_sha256 is not None:
        actual_sha = _sha256_file(model_path)
        if verify_sha256 and (not expected_sha or actual_sha != expected_sha):
            raise ChecksumMismatchError(
                f"Checkpoint SHA-256 mismatch for {model_path.name}: "
                f"expected {expected_sha!r}, got {actual_sha!r}"
            )
        if expected_sha256 is not None and actual_sha.lower() != expected_sha256.strip().lower():
            raise ChecksumMismatchError(
                f"Checkpoint SHA-256 mismatch against configured pin for {model_path.name}."
            )

    payload = joblib.load(model_path)
    threshold = float(payload.get("decision_threshold", payload["threshold"]))
    cal_method = payload.get("calibration_method", metadata.get("calibration_method"))
    conf_cal = bool(payload.get("confidence_calibrated", metadata.get("confidence_calibrated", False)))
    thresh_policy = str(payload.get("threshold_policy", metadata.get("threshold_policy", "fixed")))
    return LoadedCheckpoint(
        pipeline=payload["pipeline"],
        threshold=threshold,
        provider_version=str(payload["provider_version"]),
        normalization_version=str(payload.get("normalization_version", NORMALIZATION_VERSION)),
        metadata=metadata,
        calibration_method=cal_method,
        confidence_calibrated=conf_cal,
        threshold_policy=thresh_policy,
    )
