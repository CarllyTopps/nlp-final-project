"""Command-line interface for CivicLens NLP verification, dev-only training, comparison, and local serving."""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections.abc import Sequence
from pathlib import Path

from .api import API_TOKEN_ENV_VAR, ServiceConfig, run_server
from .artifacts import load_checkpoint, save_checkpoint
from .config import ExperimentConfig, ModelConfig, VectorizerConfig
from .evaluate import canonical_post_groups, paired_cluster_bootstrap_diff
from .export_browser import export_checkpoint_for_browser
from .integrity import verify_source_integrity
from .loader import load_training_bundle
from .schema import ALLOWED_TEXT_COL, extract_modeling_inputs, extract_slice_metadata
from .train import predict_with_threshold, train_and_evaluate_dev


def _cmd_verify_data(args: argparse.Namespace) -> int:
    report = verify_source_integrity(
        args.source,
        expected_archive_sha256=args.expected_zip_sha256,
        include_test=not args.no_test,
    )
    payload = report.to_dict()
    rendered = json.dumps(payload, indent=2, sort_keys=True)
    if args.json_out:
        out_path = Path(args.json_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(rendered, encoding="utf-8")
    print(rendered)
    return 0 if report.passed else 1


def _cmd_train_dev(args: argparse.Namespace) -> int:
    if args.config:
        config = ExperimentConfig.from_json_file(args.config)
    else:
        class_weight = None if args.class_weight == "none" else args.class_weight
        char_range = (
            tuple(int(x) for x in args.char_ngram_range.split(","))
            if args.char_ngram_range
            else None
        )
        cal_method = None if args.calibration == "none" else args.calibration
        ens_members = (
            tuple(m.strip() for m in args.ensemble_members.split(",") if m.strip())
            if args.ensemble_members
            else ("logreg", "linear_svm", "complement_nb")
        )
        ens_weights = (
            tuple(float(w.strip()) for w in args.ensemble_weights.split(",") if w.strip())
            if args.ensemble_weights
            else None
        )
        config = ExperimentConfig(
            experiment_id=args.experiment_id,
            train_view=args.train_view,
            random_seed=args.seed,
            threshold=args.threshold,
            threshold_policy=args.threshold_policy,
            precision_floor=args.precision_floor,
            oof_folds=args.oof_folds,
            bootstrap_resamples=args.bootstrap,
            cv_folds=args.cv_folds,
            vectorizer=VectorizerConfig(
                feature_mode=args.feature_mode,
                ngram_range=(args.ngram_min, args.ngram_max),
                min_df=args.min_df,
                max_df=args.max_df,
                sublinear_tf=not args.no_sublinear_tf,
                preserve_placeholders=not args.no_preserve_placeholders,
                char_ngram_range=char_range,  # type: ignore[arg-type]
                char_min_df=args.char_min_df,
                char_max_df=args.char_max_df,
                word_weight=args.word_weight,
                char_weight=args.char_weight,
            ),
            model=ModelConfig(
                model_type=args.model_type,
                c_value=args.c_value,
                class_weight=class_weight,
                pos_weight=args.pos_weight,
                penalty=args.penalty,
                alpha=args.alpha,
                l1_ratio=args.l1_ratio,
                nb_alpha=args.nb_alpha,
                calibration_method=cal_method,  # type: ignore[arg-type]
                ensemble_members=ens_members,
                ensemble_weights=ens_weights,
            ),
            expected_archive_sha256=args.expected_zip_sha256,
            exploratory_only=True,
        )

    # Hard-lock test.csv: train-dev never parses or accesses test.csv.
    bundle = load_training_bundle(
        args.source,
        allow_test=False,
        expected_archive_sha256=config.expected_archive_sha256,
        strict_manifest=True,
    )
    run = train_and_evaluate_dev(bundle, config)
    saved = save_checkpoint(
        run,
        args.out_dir,
        allow_inside_repo=False,
        include_top_features=bool(args.include_top_features),
    )

    summary = {
        "experiment_id": config.experiment_id,
        "exploratory_only": config.exploratory_only,
        "test_split_accessed": False,
        "checkpoint_dir": str(saved.directory),
        "model_sha256": saved.model_sha256,
        "decision_threshold": round(run.decision_threshold, 6),
        "threshold_policy": config.threshold_policy,
        "calibration_method": run.calibration_method,
        "confidence_calibrated": run.confidence_calibrated,
        "train_summary": run.train_summary,
        "cv_report": run.cv_report,
        "dev_overall": run.dev_report["overall"],
        "calibration": run.dev_report["calibration"],
    }
    print(json.dumps(summary, indent=2, sort_keys=True))
    return 0


def _cmd_compare_runs(args: argparse.Namespace) -> int:
    """Compare two external verified checkpoints on natural-prevalence dev.csv (test locked)."""
    bundle = load_training_bundle(
        args.source,
        allow_test=False,
        expected_archive_sha256=args.expected_zip_sha256,
        strict_manifest=True,
    )
    ckpt_a = load_checkpoint(args.checkpoint_a, verify_sha256=True)
    ckpt_b = load_checkpoint(args.checkpoint_b, verify_sha256=True)

    X_dev, y_dev = extract_modeling_inputs(
        bundle.dev,
        feature_cols=(ALLOWED_TEXT_COL,),
        dataset_name="dev",
    )
    dev_meta = extract_slice_metadata(bundle.dev)
    groups = canonical_post_groups(dev_meta)

    pred_a, prob_a = predict_with_threshold(
        ckpt_a.pipeline, X_dev, threshold=ckpt_a.decision_threshold
    )
    pred_b, prob_b = predict_with_threshold(
        ckpt_b.pipeline, X_dev, threshold=ckpt_b.decision_threshold
    )
    diff = paired_cluster_bootstrap_diff(
        y_dev,
        pred_a,
        prob_a,
        pred_b,
        prob_b,
        groups,
        n_resamples=args.bootstrap,
        seed=args.seed,
    )
    payload = {
        "split": "dev",
        "test_split_accessed": False,
        "model_a": {
            "provider_version": ckpt_a.provider_version,
            "model_sha256": ckpt_a.metadata.get("artifact", {}).get("sha256"),
            "decision_threshold": ckpt_a.decision_threshold,
            "calibration_method": ckpt_a.calibration_method,
            "confidence_calibrated": ckpt_a.confidence_calibrated,
        },
        "model_b": {
            "provider_version": ckpt_b.provider_version,
            "model_sha256": ckpt_b.metadata.get("artifact", {}).get("sha256"),
            "decision_threshold": ckpt_b.decision_threshold,
            "calibration_method": ckpt_b.calibration_method,
            "confidence_calibrated": ckpt_b.confidence_calibrated,
        },
        "paired_bootstrap_diff": diff,
    }
    rendered = json.dumps(payload, indent=2, sort_keys=True)
    if args.json_out:
        out_path = Path(args.json_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(rendered, encoding="utf-8")
    print(rendered)
    return 0


def _cmd_serve(args: argparse.Namespace) -> int:
    """Run the local loopback-only FastAPI/Uvicorn inference service.

    Reads the required API token strictly from `CIVICLENS_API_TOKEN` so secrets
    are never passed via CLI arguments or recorded in process command lines.
    """
    token = os.environ.get(API_TOKEN_ENV_VAR, "")
    embedding_model_dir: Path | None = None
    if args.embedding_model_dir is not None:
        if not args.embedding_model_dir.strip():
            print(
                "Configuration error: embedding_model_dir must be a non-empty path.",
                file=sys.stderr,
            )
            return 2
        embedding_model_dir = Path(args.embedding_model_dir)
    try:
        config = ServiceConfig(
            host=args.host,
            port=args.port,
            checkpoint_dir=Path(args.checkpoint_dir),
            expected_sha256=args.expected_sha256,
            api_token=token,
            allowed_origins=tuple(args.allowed_origin or ()),
            max_body_bytes=args.max_body_bytes,
            max_comments=args.max_comments,
            max_comment_chars=args.max_comment_chars,
            enable_topics=bool(args.enable_topics),
            embedding_model_dir=embedding_model_dir,
            embedding_expected_sha256=args.embedding_expected_sha256,
        )
    except ValueError as exc:
        print(f"Configuration error: {exc}", file=sys.stderr)
        return 2
    run_server(config)
    return 0


def _cmd_export_browser(args: argparse.Namespace) -> int:
    """Export a verified linear TF-IDF + Platt sigmoid checkpoint to compact JSON for browser inference."""
    try:
        summary = export_checkpoint_for_browser(
            args.checkpoint_dir,
            args.output,
            expected_sha256=args.expected_sha256,
        )
    except (FileNotFoundError, ValueError) as exc:
        print(f"Export error: {exc}", file=sys.stderr)
        return 2
    print(json.dumps(summary, indent=2, sort_keys=True))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="civiclens-nlp",
        description=(
            "CivicLens reproducible NLP verification, dev-only training, "
            "comparison, and local inference serving CLI."
        ),
    )
    sub = parser.add_subparsers(dest="command", required=True)

    v = sub.add_parser(
        "verify-data",
        help="Read-only in-memory dataset integrity, leakage, and parity audit (zero scoring).",
    )
    v.add_argument("--source", required=True, help="External training.zip or directory path.")
    v.add_argument("--expected-zip-sha256", default=None, help="Optional expected archive SHA-256.")
    v.add_argument(
        "--no-test",
        action="store_true",
        help="Skip test.csv structural audit (keep test.csv unparsed).",
    )
    v.add_argument("--json-out", default=None, help="Optional external path to write JSON report.")
    v.set_defaults(func=_cmd_verify_data)

    t = sub.add_parser(
        "train-dev",
        help="Fit estimator strictly on train view and evaluate ONLY on dev.csv (test locked).",
    )
    t.add_argument("--source", required=True, help="External training.zip or directory path.")
    t.add_argument(
        "--out-dir",
        required=True,
        help="External directory outside Git for model.joblib + metadata.json.",
    )
    t.add_argument("--config", default=None, help="Optional JSON ExperimentConfig file.")
    t.add_argument("--experiment-id", default="EXP-01")
    t.add_argument(
        "--train-view",
        choices=("train_balanced", "train_natural"),
        default="train_balanced",
    )
    t.add_argument(
        "--feature-mode",
        choices=("word", "char_wb", "word_and_char"),
        default="word",
    )
    t.add_argument(
        "--model-type",
        choices=(
            "logreg",
            "majority",
            "linear_svm",
            "sgd_log",
            "sgd_huber",
            "complement_nb",
            "calibrated_ensemble",
        ),
        default="logreg",
    )
    t.add_argument("--class-weight", choices=("none", "balanced"), default="none")
    t.add_argument("--pos-weight", type=float, default=None)
    t.add_argument("--c-value", type=float, default=1.0)
    t.add_argument("--penalty", choices=("l2", "elasticnet"), default="l2")
    t.add_argument("--alpha", type=float, default=1e-4)
    t.add_argument("--l1-ratio", type=float, default=0.15)
    t.add_argument("--nb-alpha", type=float, default=0.5)
    t.add_argument("--calibration", choices=("none", "sigmoid", "isotonic"), default="none")
    t.add_argument("--ensemble-members", default=None, help="Comma-separated member names.")
    t.add_argument("--ensemble-weights", default=None, help="Comma-separated member weights.")
    t.add_argument("--threshold", type=float, default=0.5)
    t.add_argument(
        "--threshold-policy",
        choices=("fixed", "oof_f1", "oof_precision_floor"),
        default="fixed",
    )
    t.add_argument("--precision-floor", type=float, default=None)
    t.add_argument("--oof-folds", type=int, default=5)
    t.add_argument("--seed", type=int, default=42)
    t.add_argument("--ngram-min", type=int, default=1)
    t.add_argument("--ngram-max", type=int, default=2)
    t.add_argument("--min-df", type=int, default=2)
    t.add_argument("--max-df", type=float, default=0.95)
    t.add_argument("--char-ngram-range", default=None, help="Optional e.g. '3,5'.")
    t.add_argument("--char-min-df", type=int, default=None)
    t.add_argument("--char-max-df", type=float, default=None)
    t.add_argument("--word-weight", type=float, default=1.0)
    t.add_argument("--char-weight", type=float, default=1.0)
    t.add_argument("--no-sublinear-tf", action="store_true")
    t.add_argument("--no-preserve-placeholders", action="store_true")
    t.add_argument("--cv-folds", type=int, default=0)
    t.add_argument("--bootstrap", type=int, default=500)
    t.add_argument("--expected-zip-sha256", default=None)
    t.add_argument("--include-top-features", action="store_true")
    t.set_defaults(func=_cmd_train_dev)

    c = sub.add_parser(
        "compare-runs",
        help="Paired post-cluster bootstrap comparison (Model B - Model A) on dev.csv (test locked).",
    )
    c.add_argument("--source", required=True, help="External training.zip or directory path.")
    c.add_argument("--checkpoint-a", required=True, help="Reference checkpoint directory (Model A).")
    c.add_argument("--checkpoint-b", required=True, help="Candidate checkpoint directory (Model B).")
    c.add_argument("--bootstrap", type=int, default=1000)
    c.add_argument("--seed", type=int, default=42)
    c.add_argument("--expected-zip-sha256", default=None)
    c.add_argument("--json-out", default=None)
    c.set_defaults(func=_cmd_compare_runs)

    s = sub.add_parser(
        "serve",
        help="Run the local loopback-only FastAPI/Uvicorn inference service.",
    )
    s.add_argument(
        "--checkpoint-dir",
        required=True,
        help="External directory containing verified model.joblib and metadata.json.",
    )
    s.add_argument(
        "--host",
        default="127.0.0.1",
        help="Bind to the extension's IPv4 loopback address (127.0.0.1 only).",
    )
    s.add_argument(
        "--port",
        type=int,
        default=8765,
        help="Loopback TCP port (default: 8765).",
    )
    s.add_argument(
        "--expected-sha256",
        default=None,
        help="Optional pinned SHA-256 hex digest for model.joblib (fails closed on mismatch).",
    )
    s.add_argument(
        "--allowed-origin",
        action="append",
        default=[],
        help="Allowlisted CORS origin (repeatable; e.g. chrome-extension://<id>).",
    )
    s.add_argument(
        "--max-body-bytes",
        type=int,
        default=1_048_576,
        help="Maximum HTTP request body size in bytes (default: 1048576).",
    )
    s.add_argument(
        "--max-comments",
        type=int,
        default=1_000,
        help="Maximum comments per /v1/analyze request (default: 1000).",
    )
    s.add_argument(
        "--max-comment-chars",
        type=int,
        default=10_000,
        help="Maximum characters per individual comment (default: 10000).",
    )
    s.add_argument(
        "--enable-topics",
        action="store_true",
        default=False,
        help="Opt in to local topic discovery on POST /v1/topics (default: disabled).",
    )
    s.add_argument(
        "--embedding-model-dir",
        default=None,
        help="Optional local directory containing a verified offline topic embedding model.",
    )
    s.add_argument(
        "--embedding-expected-sha256",
        default=None,
        help="Optional pinned 64-character SHA-256 manifest digest for the topic embedding model directory.",
    )
    s.set_defaults(func=_cmd_serve)

    e = sub.add_parser(
        "export-browser",
        help="Export a verified linear TF-IDF + Platt sigmoid checkpoint to JSON for in-browser inference.",
    )
    e.add_argument(
        "--checkpoint-dir",
        required=True,
        help="External directory containing verified model.joblib and metadata.json.",
    )
    e.add_argument(
        "--output",
        required=True,
        help="External output JSON file path (keep outside Git).",
    )
    e.add_argument(
        "--expected-sha256",
        default=None,
        help="Optional pinned SHA-256 hex digest for model.joblib (fails closed on mismatch).",
    )
    e.set_defaults(func=_cmd_export_browser)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    sys.exit(main())
