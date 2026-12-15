"""Command-line interface for CivicLens NLP integrity verification and dev-only training."""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from pathlib import Path

from .artifacts import save_checkpoint
from .config import ExperimentConfig, ModelConfig, VectorizerConfig
from .integrity import verify_source_integrity
from .loader import load_training_bundle
from .train import train_and_evaluate_dev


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
        config = ExperimentConfig(
            experiment_id=args.experiment_id,
            train_view=args.train_view,
            random_seed=args.seed,
            threshold=args.threshold,
            bootstrap_resamples=args.bootstrap,
            cv_folds=args.cv_folds,
            vectorizer=VectorizerConfig(
                ngram_range=(args.ngram_min, args.ngram_max),
                min_df=args.min_df,
                max_df=args.max_df,
                sublinear_tf=not args.no_sublinear_tf,
                preserve_placeholders=not args.no_preserve_placeholders,
                char_ngram_range=char_range,  # type: ignore[arg-type]
            ),
            model=ModelConfig(
                model_type=args.model_type,
                c_value=args.c_value,
                class_weight=class_weight,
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
    saved = save_checkpoint(run, args.out_dir, allow_inside_repo=False)

    summary = {
        "experiment_id": config.experiment_id,
        "exploratory_only": config.exploratory_only,
        "test_split_accessed": False,
        "checkpoint_dir": str(saved.directory),
        "model_sha256": saved.model_sha256,
        "train_summary": run.train_summary,
        "cv_report": run.cv_report,
        "dev_overall": run.dev_report["overall"],
        "calibration": run.dev_report["calibration"],
    }
    print(json.dumps(summary, indent=2, sort_keys=True))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="civiclens-nlp",
        description="CivicLens reproducible NLP verification and dev-only baseline CLI.",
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
        help="Fit baseline strictly on train view and evaluate ONLY on dev.csv (test locked).",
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
    t.add_argument("--model-type", choices=("logreg", "majority"), default="logreg")
    t.add_argument("--class-weight", choices=("none", "balanced"), default="none")
    t.add_argument("--c-value", type=float, default=1.0)
    t.add_argument("--threshold", type=float, default=0.5)
    t.add_argument("--seed", type=int, default=42)
    t.add_argument("--ngram-min", type=int, default=1)
    t.add_argument("--ngram-max", type=int, default=2)
    t.add_argument("--min-df", type=int, default=2)
    t.add_argument("--max-df", type=float, default=0.95)
    t.add_argument("--char-ngram-range", default=None, help="Optional e.g. '3,5'.")
    t.add_argument("--no-sublinear-tf", action="store_true")
    t.add_argument("--no-preserve-placeholders", action="store_true")
    t.add_argument("--cv-folds", type=int, default=0)
    t.add_argument("--bootstrap", type=int, default=500)
    t.add_argument("--expected-zip-sha256", default=None)
    t.set_defaults(func=_cmd_train_dev)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    sys.exit(main())
