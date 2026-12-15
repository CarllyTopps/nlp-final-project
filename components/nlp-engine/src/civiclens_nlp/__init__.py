"""CivicLens reproducible NLP pipeline foundation."""

from __future__ import annotations

__version__ = "0.1.0"

from .api import ServiceConfig, create_app, run_server

__all__ = ["__version__", "ServiceConfig", "create_app", "run_server"]
