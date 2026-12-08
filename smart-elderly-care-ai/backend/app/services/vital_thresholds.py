"""Compatibility alias; canonical implementation lives in app.services.vitals.vital_thresholds."""
import sys
from app.services.vitals import vital_thresholds as _impl

sys.modules[__name__] = _impl
