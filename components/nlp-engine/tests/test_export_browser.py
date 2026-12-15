"""Synthetic unit tests for exporting verified linear TF-IDF checkpoints to browser JSON."""

from __future__ import annotations

import hashlib
import json
import math
import re
from pathlib import Path
from typing import Any

import pytest

from civiclens_nlp.artifacts import ArtifactLocationError, save_checkpoint
from civiclens_nlp.cli import main
from civiclens_nlp.config import ExperimentConfig, ModelConfig, VectorizerConfig
from civiclens_nlp.export_browser import export_checkpoint_for_browser
from civiclens_nlp.features import PLACEHOLDER_TOKEN_PATTERN, placeholder_safe_preprocessor
from civiclens_nlp.loader import ChecksumMismatchError, load_training_bundle
from civiclens_nlp.normalize import normalize_for_inference
from civiclens_nlp.train import predict_with_threshold, train_and_evaluate_dev
from conftest import build_synthetic_split_rows

_WORD_TOKEN_RE = re.compile(PLACEHOLDER_TOKEN_PATTERN)
_WS_RE = re.compile(r"\s+")

_SYNTHETIC_PROBES: tuple[str, ...] = (
    "Please repair the broken streetlight along Zone 1 road.",
    "Pakiayos po ang kanal sa kanto dahil bumabaha tuwing ulan.",
    "Salamat po sa mabilis na aksyon ng opisina.",
    "NA",
    "Please contact Mayor Juan Cruz at test@example.com or 09171234567 via https://example.com/p/123 @user1",
    "Pakiayos po ang traffic light sa kanto <NAME> <URL> <NUM>",
    "repair repair broken broken streetlight streetlight please please!",
    "a I ! ? 1 po na ng sa",
    "🔥🚧 Paki-check po ang lubak sa Niña Street!!! 🙏",
    "xyzzy qqqqq zzzzz 123",
)


def _sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _score_exported_browser_json(artifact: dict[str, Any], norm_text: str) -> tuple[float, float, int]:
    """Independent reference evaluator mirroring browser-analysis.ts strictly from exported JSON."""
    pre = placeholder_safe_preprocessor(norm_text)

    def _dot_section(counts: dict[int, int], sec: dict[str, Any]) -> float:
        if not counts:
            return 0.0
        idf = sec["idf"]
        coef = sec["coef"]
        sublinear = bool(sec["sublinearTf"])
        norm_sq = 0.0
        dot = 0.0
        for idx, tf in counts.items():
            val = (1.0 + math.log(tf) if sublinear else float(tf)) * idf[idx]
            norm_sq += val * val
            dot += val * coef[idx]
        if norm_sq <= 0.0:
            return 0.0
        return (dot / math.sqrt(norm_sq)) * float(sec["weight"])

    word_sec = artifact["word"]
    word_index = {term: idx for idx, term in enumerate(word_sec["terms"])}
    tokens = _WORD_TOKEN_RE.findall(pre)
    w_min, w_max = word_sec["ngramRange"]
    w_counts: dict[int, int] = {}
    for n in range(w_min, w_max + 1):
        for i in range(len(tokens) - n + 1):
            idx = word_index.get(" ".join(tokens[i : i + n]))
            if idx is not None:
                w_counts[idx] = w_counts.get(idx, 0) + 1

    char_sec = artifact["charWb"]
    char_index = {term: idx for idx, term in enumerate(char_sec["terms"])}
    c_min, c_max = char_sec["ngramRange"]
    c_counts: dict[int, int] = {}
    for word in _WS_RE.sub(" ", pre).split():
        padded = f" {word} "
        lw = len(padded)
        for n in range(c_min, c_max + 1):
            if lw < n:
                continue
            for i in range(lw - n + 1):
                idx = char_index.get(padded[i : i + n])
                if idx is not None:
                    c_counts[idx] = c_counts.get(idx, 0) + 1

    raw = _dot_section(w_counts, word_sec) + _dot_section(c_counts, char_sec) + float(artifact["intercept"])
    cal = artifact["calibrator"]
    logit = float(cal["a"]) * raw + float(cal["b"])
    prob = 1.0 / (1.0 + math.exp(-logit)) if logit >= 0.0 else math.exp(logit) / (1.0 + math.exp(logit))
    pred = 1 if prob >= float(artifact["decisionThreshold"]) else 0
    return raw, prob, pred


def _train_synthetic_checkpoint(
    synthetic_zip: Path,
    ckpt_dir: Path,
    *,
    experiment_id: str = "SYNTH-BROWSER-01",
    model_type: str = "linear_svm",
    calibration_method: str | None = "sigmoid",
    feature_mode: str = "word_and_char",
    ngram_range: tuple[int, int] = (1, 2),
    preserve_placeholders: bool = True,
    word_weight: float = 1.0,
    char_weight: float = 1.0,
    threshold: float = 0.335,
) -> tuple[Path, str, Any]:
    bundle = load_training_bundle(synthetic_zip, allow_test=False, strict_manifest=True)
    cfg = ExperimentConfig(
        experiment_id=experiment_id,
        train_view="train_natural",
        random_seed=42,
        threshold=threshold,
        threshold_policy="fixed",
        oof_folds=2,
        bootstrap_resamples=10,
        cv_folds=0,
        vectorizer=VectorizerConfig(
            feature_mode=feature_mode,  # type: ignore[arg-type]
            ngram_range=ngram_range,
            min_df=1,
            max_df=0.95,
            sublinear_tf=True,
            preserve_placeholders=preserve_placeholders,
            char_ngram_range=(3, 5) if feature_mode != "word" else None,
            char_min_df=1,
            char_max_df=0.95,
            word_weight=word_weight,
            char_weight=char_weight,
        ),
        model=ModelConfig(
            model_type=model_type,  # type: ignore[arg-type]
            c_value=1.0,
            class_weight="balanced" if model_type != "complement_nb" else None,
            calibration_method=calibration_method,  # type: ignore[arg-type]
        ),
    )
    run = train_and_evaluate_dev(bundle, cfg)
    saved = save_checkpoint(run, ckpt_dir, allow_inside_repo=False)
    return ckpt_dir, saved.model_sha256, run.pipeline


def test_export_checkpoint_for_browser_structure_parity_and_immutability(
    synthetic_zip: Path, tmp_path: Path
) -> None:
    ckpt_dir, sha256, pipeline = _train_synthetic_checkpoint(
        synthetic_zip,
        tmp_path / "ckpt",
        word_weight=0.75,
        char_weight=1.25,
    )
    model_before = _sha256_file(ckpt_dir / "model.joblib")
    meta_before = _sha256_file(ckpt_dir / "metadata.json")
    assert model_before == sha256

    out_path = tmp_path / "browser-model.json"
    summary = export_checkpoint_for_browser(
        ckpt_dir,
        out_path,
        expected_sha256=sha256,
    )
    assert out_path.exists()
    assert summary["model_id"] == "SYNTH-BROWSER-01"
    assert summary["model_sha256"] == sha256
    assert summary["word_terms"] > 0
    assert summary["char_terms"] > 0

    # Frozen checkpoint files must remain byte-for-byte untouched by export.
    assert _sha256_file(ckpt_dir / "model.joblib") == model_before
    assert _sha256_file(ckpt_dir / "metadata.json") == meta_before

    raw_json = out_path.read_text(encoding="utf-8")
    loaded = json.loads(raw_json)
    assert loaded["schemaVersion"] == 1
    assert loaded["modelId"] == "SYNTH-BROWSER-01"
    assert loaded["decisionThreshold"] == pytest.approx(0.335, abs=0.0)
    assert loaded["confidenceCalibrated"] is True
    assert loaded["modelSha256"] == sha256
    assert loaded["word"]["weight"] == pytest.approx(0.75)
    assert loaded["charWb"]["weight"] == pytest.approx(1.25)
    assert len(loaded["word"]["terms"]) == len(loaded["word"]["idf"]) == len(loaded["word"]["coef"])
    assert len(loaded["charWb"]["terms"]) == len(loaded["charWb"]["idf"]) == len(loaded["charWb"]["coef"])
    assert isinstance(loaded["intercept"], float)
    assert isinstance(loaded["calibrator"]["a"], float)
    assert isinstance(loaded["calibrator"]["b"], float)

    # Privacy check: zero raw synthetic comment strings or local paths in exported JSON.
    assert str(tmp_path) not in raw_json
    for rows in build_synthetic_split_rows().values():
        for row in rows:
            if len(row["comment_text"]) >= 12:
                assert row["comment_text"] not in raw_json

    # Full end-to-end parity: raw score, calibrated probability, and thresholded label.
    for probe in _SYNTHETIC_PROBES:
        norm = normalize_for_inference(probe)
        py_raw = float(pipeline.base_pipeline.decision_function([norm])[0])
        py_preds, py_probs = predict_with_threshold(pipeline, [norm], threshold=0.335)
        js_raw, js_prob, js_pred = _score_exported_browser_json(loaded, norm)
        assert js_raw == pytest.approx(py_raw, abs=1e-5)
        assert js_prob == pytest.approx(float(py_probs[0]), abs=1e-6)
        assert js_pred == int(py_preds[0])

    # CLI subcommand produces deterministic byte-identical JSON.
    cli_out = tmp_path / "cli-model.json"
    rc = main(
        [
            "export-browser",
            "--checkpoint-dir",
            str(ckpt_dir),
            "--output",
            str(cli_out),
            "--expected-sha256",
            sha256,
        ]
    )
    assert rc == 0
    assert cli_out.read_bytes() == out_path.read_bytes()


def test_export_browser_supports_calibrated_logreg_parity(
    synthetic_zip: Path, tmp_path: Path
) -> None:
    ckpt_dir, sha256, pipeline = _train_synthetic_checkpoint(
        synthetic_zip,
        tmp_path / "ckpt_lr",
        experiment_id="SYNTH-BROWSER-LR",
        model_type="logreg",
        calibration_method="sigmoid",
        threshold=0.415,
    )
    out_path = tmp_path / "lr-model.json"
    export_checkpoint_for_browser(ckpt_dir, out_path, expected_sha256=sha256)
    loaded = json.loads(out_path.read_text(encoding="utf-8"))
    assert loaded["modelId"] == "SYNTH-BROWSER-LR"
    assert loaded["decisionThreshold"] == pytest.approx(0.415, abs=0.0)

    for probe in _SYNTHETIC_PROBES:
        norm = normalize_for_inference(probe)
        py_preds, py_probs = predict_with_threshold(pipeline, [norm], threshold=0.415)
        _, js_prob, js_pred = _score_exported_browser_json(loaded, norm)
        assert js_prob == pytest.approx(float(py_probs[0]), abs=1e-6)
        assert js_pred == int(py_preds[0])


def test_export_browser_fails_closed_on_sha256_and_missing_checkpoint(
    synthetic_zip: Path, tmp_path: Path
) -> None:
    ckpt_dir, sha256, _ = _train_synthetic_checkpoint(synthetic_zip, tmp_path / "ckpt")

    # 1. Wrong expected_sha256 pin (Python API)
    bad_out = tmp_path / "bad_pin.json"
    with pytest.raises(ChecksumMismatchError, match="SHA-256"):
        export_checkpoint_for_browser(ckpt_dir, bad_out, expected_sha256="0" * 64)
    assert not bad_out.exists()

    # 2. Wrong --expected-sha256 pin (CLI returns exit code 2, writes nothing)
    cli_bad = tmp_path / "cli_bad_pin.json"
    rc = main(
        [
            "export-browser",
            "--checkpoint-dir",
            str(ckpt_dir),
            "--output",
            str(cli_bad),
            "--expected-sha256",
            "0" * 64,
        ]
    )
    assert rc == 2
    assert not cli_bad.exists()

    # 3. Missing checkpoint directory fails closed (API & CLI)
    missing_out = tmp_path / "missing.json"
    with pytest.raises(FileNotFoundError):
        export_checkpoint_for_browser(tmp_path / "does_not_exist", missing_out)
    assert not missing_out.exists()
    assert (
        main(
            [
                "export-browser",
                "--checkpoint-dir",
                str(tmp_path / "does_not_exist"),
                "--output",
                str(missing_out),
            ]
        )
        == 2
    )

    # 4. Tampered model.joblib fails closed even when expected_sha256 is omitted
    tampered_dir = tmp_path / "ckpt_tampered"
    tampered_dir.mkdir()
    (tampered_dir / "metadata.json").write_bytes((ckpt_dir / "metadata.json").read_bytes())
    (tampered_dir / "model.joblib").write_bytes((ckpt_dir / "model.joblib").read_bytes() + b"x")
    tampered_out = tmp_path / "tampered.json"
    with pytest.raises(ChecksumMismatchError, match="SHA-256"):
        export_checkpoint_for_browser(tampered_dir, tampered_out)
    assert not tampered_out.exists()

    # 5. Missing artifact.sha256 in metadata.json fails closed
    no_sha_dir = tmp_path / "ckpt_no_sha"
    no_sha_dir.mkdir()
    meta_obj = json.loads((ckpt_dir / "metadata.json").read_text(encoding="utf-8"))
    meta_obj["artifact"].pop("sha256", None)
    (no_sha_dir / "metadata.json").write_text(json.dumps(meta_obj), encoding="utf-8")
    (no_sha_dir / "model.joblib").write_bytes((ckpt_dir / "model.joblib").read_bytes())
    no_sha_out = tmp_path / "no_sha.json"
    with pytest.raises(ChecksumMismatchError, match="SHA-256"):
        export_checkpoint_for_browser(no_sha_dir, no_sha_out)
    assert not no_sha_out.exists()

    # 6. Missing config.experiment_id in metadata.json fails closed (never fabricates EXP-10)
    no_id_dir = tmp_path / "ckpt_no_id"
    no_id_dir.mkdir()
    meta_no_id = json.loads((ckpt_dir / "metadata.json").read_text(encoding="utf-8"))
    meta_no_id["config"].pop("experiment_id", None)
    (no_id_dir / "metadata.json").write_text(json.dumps(meta_no_id), encoding="utf-8")
    (no_id_dir / "model.joblib").write_bytes((ckpt_dir / "model.joblib").read_bytes())
    no_id_out = tmp_path / "no_id.json"
    with pytest.raises(ValueError, match="experiment_id"):
        export_checkpoint_for_browser(no_id_dir, no_id_out, expected_sha256=sha256)
    assert not no_id_out.exists()

    # 7. Invalid precision fails closed
    bad_prec_out = tmp_path / "bad_prec.json"
    with pytest.raises(ValueError, match="precision"):
        export_checkpoint_for_browser(ckpt_dir, bad_prec_out, expected_sha256=sha256, precision=-1)
    assert not bad_prec_out.exists()


@pytest.mark.parametrize(
    "case_name,kwargs,error_match",
    [
        ("uncalibrated_logreg", {"model_type": "logreg", "calibration_method": None}, "sigmoid"),
        ("isotonic", {"calibration_method": "isotonic"}, "sigmoid"),
        ("word_only", {"feature_mode": "word"}, "FeatureUnion"),
        ("non_linear_nb", {"model_type": "complement_nb"}, "linear classifier"),
        ("ensemble", {"model_type": "calibrated_ensemble"}, "sigmoid"),
        ("no_placeholder_preservation", {"preserve_placeholders": False}, "placeholder-safe"),
        ("trigram_word", {"ngram_range": (1, 3)}, "ngram_range"),
    ],
)
def test_export_browser_rejects_incompatible_checkpoints(
    synthetic_zip: Path,
    tmp_path: Path,
    case_name: str,
    kwargs: dict[str, Any],
    error_match: str,
) -> None:
    ckpt_dir, sha256, _ = _train_synthetic_checkpoint(
        synthetic_zip,
        tmp_path / f"ckpt_{case_name}",
        experiment_id=f"SYNTH-{case_name.upper()}",
        **kwargs,
    )
    out_path = tmp_path / f"{case_name}.json"
    with pytest.raises(ValueError, match=error_match):
        export_checkpoint_for_browser(ckpt_dir, out_path, expected_sha256=sha256)
    assert not out_path.exists()


def test_export_browser_refuses_writing_inside_git_repo_by_default(
    synthetic_zip: Path, tmp_path: Path
) -> None:
    ckpt_dir, sha256, _ = _train_synthetic_checkpoint(synthetic_zip, tmp_path / "ckpt_git")

    # Active project repository path is rejected by default
    repo_target = Path(__file__).resolve().parent / "_should_not_exist_browser_model.json"
    with pytest.raises(ArtifactLocationError):
        export_checkpoint_for_browser(ckpt_dir, repo_target, expected_sha256=sha256)
    assert not repo_target.exists()

    # Arbitrary synthetic Git worktree is also rejected unless explicitly overridden
    fake_repo = tmp_path / "fake_repo"
    (fake_repo / ".git").mkdir(parents=True)
    fake_target = fake_repo / "exported.json"
    with pytest.raises(ArtifactLocationError):
        export_checkpoint_for_browser(ckpt_dir, fake_target, expected_sha256=sha256)
    assert not fake_target.exists()

    summary = export_checkpoint_for_browser(
        ckpt_dir,
        fake_target,
        expected_sha256=sha256,
        allow_inside_repo=True,
    )
    assert fake_target.exists()
    assert summary["model_sha256"] == sha256
